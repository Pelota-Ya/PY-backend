import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In, MoreThan } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { addLocalDays, isValidLocalDate } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { cancelIfActive, insertBooking } from '@/bookings/booking-insert';
import type { Club } from '@/clubs/club.entity';
import { ApiError, isPgError, notFound, PG } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { fitsSchedule } from '@/courts/core/schedule';
import { CustomersService } from '@/customers/customers.service';
import { clashMessage } from './core/clashes';
import { occurrencesBetween, type RecurringRule } from './occurrences';
import { findClashes } from './recurring-clash-finder';
import type { CreateRecurringBookingDto } from './recurring-bookings.dto';
import { RecurringBooking } from './recurring-booking.entity';
import { recurringBookingView } from './recurring-booking.view';
import { RecurringConflict } from './recurring-conflict.entity';
import { RecurringMaterializerService } from './recurring-materializer.service';

const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const error = (status: HttpStatus, code: string, message: string) => new ApiError(status, code, message);
const ruleNotFound = () => notFound('No encontramos ese turno fijo.');
const notActive = () => error(HttpStatus.CONFLICT, 'NOT_ACTIVE', 'Este turno fijo ya está dado de baja.');
const idTaken = () =>
  error(HttpStatus.CONFLICT, 'ID_TAKEN', 'No se pudo guardar el turno fijo. Cerrá el formulario y cargalo de nuevo.');
/** En la respuesta del choque: el mensaje nombra el primero y cuenta todos. */
const MAX_CLASH_DETAILS = 20;
/** Hasta dónde se puede saltear una fecha. */
const SKIP_MAX_DAYS = 366;

/**
 * Alta, baja y fechas salteadas de turnos fijos desde el panel. No hay "pausa": para vacaciones se saltean fechas.
 * Un turno fijo nunca se crea si alguna de sus fechas futuras choca con otro turno fijo, una reserva o un bloqueo.
 */
@Injectable()
export class RecurringBookingsService {
  private readonly logger = new Logger(RecurringBookingsService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly availability: AvailabilityService,
    private readonly customers: CustomersService,
    private readonly materializer: RecurringMaterializerService,
  ) {}

  /** Turnos fijos vigentes del club, con sus próximas fechas (agendada, salteada o con choque). */
  async list(club: Club, now = new Date()) {
    const today = this.availability.today(club, now);
    const rules = (
      await this.ds.getRepository(RecurringBooking).find({
        where: { clubId: club.id, active: true },
        relations: { customer: true, court: true },
        order: { dayOfWeek: 'ASC', startMinute: 'ASC' },
      })
    ).filter((r) => r.endsOn === null || r.endsOn >= today);
    return this.views(rules, now);
  }

  async create(club: Club, dto: CreateRecurringBookingDto, now = new Date()) {
    const repo = this.ds.getRepository(RecurringBooking);
    // Reintento de un alta que ya se guardó: se devuelve la misma.
    if (await this.alreadyCreated(club, dto.id)) return this.one(club, dto.id, now);

    const court = await this.ds
      .getRepository(Court)
      .findOne({ where: { id: dto.courtId, clubId: club.id }, relations: { priceRules: true } });
    if (!court) throw notFound('No encontramos esa cancha.');
    if (!court.active) throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'COURT_INACTIVE', 'Esa cancha está desactivada.');
    const rule = this.ruleFrom(club, court, dto, now);
    this.assertOpen(club, court, rule);

    const created = await this.ds.transaction(async (em) => {
      // Lock de la cancha: dos altas simultáneas en la misma cancha no pasan las dos el chequeo de choques.
      await em.findOne(Court, { where: { id: court.id }, lock: { mode: 'pessimistic_write' } });
      // Doble toque: el otro pedido la guardó mientras este esperaba el lock.
      if (await this.alreadyCreated(club, dto.id, em)) return false;
      const clashes = await findClashes(em, court.id, rule, club.timezone, this.availability.today(club, now), now);
      if (clashes.length > 0) {
        throw new ApiError(HttpStatus.CONFLICT, 'RECURRING_CLASH', clashMessage(clashes, club.timezone), {
          clashes: clashes.slice(0, MAX_CLASH_DETAILS),
          total: clashes.length,
        });
      }
      const customer = await this.customers.upsertByPhone(
        club.id,
        dto.customerName,
        dto.customerPhone,
        { overwriteName: true },
        em,
      );
      await em.insert(RecurringBooking, {
        id: dto.id,
        clubId: club.id,
        courtId: court.id,
        customerId: customer.id,
        label: dto.label ?? null,
        price: dto.price ?? null,
        ...rule,
      });
      return true;
    });

    if (created) {
      const saved = await repo.findOneOrFail({ where: { id: dto.id }, relations: { club: true } });
      try {
        await this.materializer.materializeOne(saved, now);
      } catch (e) {
        // El turno fijo ya quedó guardado: si falla agendar las fechas ahora, las agenda el job de la noche.
        this.logger.error(`Turno fijo ${saved.id}: no se pudieron agendar sus fechas al crearlo: ${String(e)}`);
      }
    }
    return this.one(club, dto.id, now);
  }

  /** true si ya existe un turno fijo con ese id en este club; ID_TAKEN si es de otro club. */
  private async alreadyCreated(club: Club, id: string, em: EntityManager = this.ds.manager) {
    const previous = await em.findOneBy(RecurringBooking, { id });
    if (previous && previous.clubId !== club.id) throw idTaken();
    return previous !== null;
  }

  /** Baja: deja de agendarse, se cancelan sus fechas futuras y se descartan sus avisos de choque. */
  async end(club: Club, id: string, now = new Date()) {
    const today = this.availability.today(club, now);
    const cancelled = await this.ds.transaction(async (em) => {
      const rule = await em.findOne(RecurringBooking, {
        where: { id, clubId: club.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!rule) throw ruleNotFound();
      if (!rule.active) throw notActive();
      await em.update(
        RecurringBooking,
        { id },
        // La base exige ends_on >= starts_on (un turno fijo que todavía no empezó).
        { active: false, endsOn: rule.startsOn > today ? rule.startsOn : today },
      );
      const r = await em.update(
        Booking,
        { recurringBookingId: id, clubId: club.id, status: In(ACTIVE_STATUSES), startsAt: MoreThan(now) },
        { status: 'cancelled', cancelledAt: now, cancelledBy: 'club' },
      );
      await em.update(RecurringConflict, { recurringBookingId: id, resolved: false }, { resolved: true });
      return r.affected ?? 0;
    });
    return { recurringBooking: await this.one(club, id, now), cancelledCount: cancelled };
  }

  /**
   * Saltea una fecha ("este martes no vienen"). Si ya estaba agendada se cancela; si todavía no, se guarda cancelada
   * para que el job no la cree. Si esa fecha tenía un aviso de choque, queda resuelto.
   */
  async skip(club: Club, id: string, date: string, now = new Date()) {
    if (!isValidLocalDate(date)) throw error(HttpStatus.BAD_REQUEST, 'BAD_DATE', 'La fecha no es válida.');
    const rule = await this.ds.getRepository(RecurringBooking).findOneBy({ id, clubId: club.id });
    if (!rule) throw ruleNotFound();
    if (!rule.active) throw notActive();
    const [occ] = occurrencesBetween(rule, date, 1, club.timezone);
    if (!occ)
      throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'NOT_AN_OCCURRENCE', 'Ese día no le toca a este turno fijo.');
    if (occ.startsAt <= now) throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'PAST_DATE', 'Esa fecha ya pasó.');
    if (date > addLocalDays(this.availability.today(club, now), SKIP_MAX_DAYS))
      throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_FAR', 'Se pueden saltear fechas de hasta un año adelante.');

    const existing = await this.ds.getRepository(Booking).findOneBy({ recurringBookingId: id, startsAt: occ.startsAt });
    if (existing && ACTIVE_STATUSES.includes(existing.status)) {
      await cancelIfActive(this.ds, existing.id, 'club', now);
    } else if (!existing) {
      await this.insertSkipped(club, rule, occ.startsAt, occ.endsAt, now);
    }
    await this.ds
      .getRepository(RecurringConflict)
      .update({ recurringBookingId: id, startsAt: occ.startsAt }, { resolved: true });
    return this.one(club, id, now);
  }

  /** El encargado ya resolvió el choque (llamó al cliente, lo pasó a otra cancha): deja de verse en la agenda. */
  async resolveConflict(club: Club, conflictId: string) {
    const r = await this.ds
      .getRepository(RecurringConflict)
      .update({ id: conflictId, clubId: club.id }, { resolved: true });
    if (!r.affected) throw notFound('No encontramos ese aviso.');
    return { id: conflictId, resolved: true };
  }

  private ruleFrom(club: Club, court: Court, dto: CreateRecurringBookingDto, now: Date): RecurringRule {
    const today = this.availability.today(club, now);
    const startsOn = dto.startsOn ?? today;
    const endsOn = dto.endsOn ?? null;
    if (!isValidLocalDate(startsOn) || (endsOn && !isValidLocalDate(endsOn)))
      throw error(HttpStatus.BAD_REQUEST, 'BAD_DATE', 'La fecha no es válida.');
    if (startsOn < today)
      throw error(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'PAST_DATE',
        'El turno fijo no puede empezar en una fecha que ya pasó.',
      );
    if (endsOn && endsOn < startsOn)
      throw error(HttpStatus.BAD_REQUEST, 'BAD_RANGE', 'La fecha de fin tiene que ser después de la de inicio.');
    const durationMinutes = dto.durationMinutes ?? court.slotMinutes;
    if (durationMinutes % 15 !== 0)
      throw error(HttpStatus.BAD_REQUEST, 'BAD_RANGE', 'La duración tiene que ser de 15 minutos o múltiplos.');
    return { dayOfWeek: dto.dayOfWeek, startMinute: dto.startMinute, durationMinutes, startsOn, endsOn };
  }

  /**
   * El turno tiene que caer entero dentro del horario de la cancha ese día, sin huecos en el medio (las franjas son
   * semanales, así que alcanza con mirarlo una vez). Contempla las franjas que cruzan la medianoche.
   */
  private assertOpen(club: Club, court: Court, rule: RecurringRule) {
    if (occurrencesBetween(rule, rule.startsOn, 7, club.timezone).length === 0)
      throw error(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'NO_DATES',
        `No hay ningún ${DAYS[rule.dayOfWeek]} entre esas fechas.`,
      );
    if (!fitsSchedule(court.priceRules, rule.dayOfWeek, rule.startMinute, rule.durationMinutes)) {
      throw error(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'OUTSIDE_HOURS',
        'La cancha está cerrada en ese horario. Revisá el día, la hora y la duración.',
      );
    }
  }

  private async insertSkipped(club: Club, rule: RecurringBooking, startsAt: Date, endsAt: Date, now: Date) {
    try {
      await insertBooking(
        this.ds,
        {
          clubId: club.id,
          courtId: rule.courtId,
          customerId: rule.customerId,
          startsAt,
          endsAt,
          price: rule.price,
          kind: 'booking',
          source: 'recurring',
          status: 'cancelled',
          cancelledAt: now,
          cancelledBy: 'club',
          recurringBookingId: rule.id,
        },
        club.name,
      );
    } catch (e) {
      // El job la creó justo ahora: se cancela esa.
      if (!isPgError(e, PG.UNIQUE_VIOLATION)) throw e;
      const created = await this.ds.getRepository(Booking).findOneByOrFail({ recurringBookingId: rule.id, startsAt });
      if (ACTIVE_STATUSES.includes(created.status)) await cancelIfActive(this.ds, created.id, 'club', now);
    }
  }

  /** Vista del panel de un turno fijo del club (con sus próximas fechas). */
  async one(club: Club, id: string, now = new Date()) {
    const rule = await this.ds.getRepository(RecurringBooking).findOne({
      where: { id, clubId: club.id },
      relations: { customer: true, court: true },
    });
    if (!rule) throw ruleNotFound();
    return (await this.views([rule], now))[0];
  }

  private async views(rules: RecurringBooking[], now: Date) {
    const ids = rules.map((r) => r.id);
    if (ids.length === 0) return [];
    const [bookings, conflicts] = await Promise.all([
      this.ds.getRepository(Booking).find({
        where: { recurringBookingId: In(ids), startsAt: MoreThan(now) },
        order: { startsAt: 'ASC' },
      }),
      this.ds.getRepository(RecurringConflict).find({
        where: { recurringBookingId: In(ids), resolved: false, startsAt: MoreThan(now) },
      }),
    ]);
    return rules.map((r) =>
      recurringBookingView(
        r,
        bookings.filter((b) => b.recurringBookingId === r.id),
        conflicts.filter((c) => c.recurringBookingId === r.id),
      ),
    );
  }
}
