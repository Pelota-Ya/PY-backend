import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In, IsNull, MoreThan } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { isValidLocalDate } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { CustomersService } from '@/customers/customers.service';
import { assertFitsSchedule, assertHasDates } from './assert-fits-schedule';
import { EVERY_WEEK, normalizeWeeks, type RecurringRule } from './occurrences';
import { findClashes, findUnscheduledDates } from './recurring-clash-finder';
import type { CreateRecurringBookingDto } from './recurring-bookings.dto';
import { RecurringBooking } from './recurring-booking.entity';
import { recurringBookingView } from './recurring-booking.view';
import { RecurringConflict } from './recurring-conflict.entity';
import { badDuration, clashError, courtInactive, notActive, ruleNotFound } from './recurring-errors';
import { RecurringMaterializerService } from './recurring-materializer.service';

const error = (status: HttpStatus, code: string, message: string) => new ApiError(status, code, message);
const idTaken = () =>
  error(HttpStatus.CONFLICT, 'ID_TAKEN', 'No se pudo guardar el turno fijo. Cerrá el formulario y cargalo de nuevo.');

/**
 * Alta y baja de turnos fijos desde el panel (las fechas salteadas, en RecurringDatesService). No hay "pausa": para vacaciones se saltean fechas.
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

  /** Turnos fijos vigentes del club, con sus próximas fechas (agendada, salteada, tapada por un bloqueo o con choque). */
  async list(club: Club, now = new Date()) {
    const today = this.availability.today(club, now);
    const rules = (
      await this.ds.getRepository(RecurringBooking).find({
        where: { clubId: club.id, active: true },
        relations: { customer: true, court: true },
        order: { dayOfWeek: 'ASC', startMinute: 'ASC' },
      })
    ).filter((r) => r.endsOn === null || r.endsOn >= today);
    return this.views(rules, club.timezone, now);
  }

  async create(club: Club, dto: CreateRecurringBookingDto, now = new Date()) {
    const repo = this.ds.getRepository(RecurringBooking);
    // Reintento de un alta que ya se guardó: se devuelve la misma.
    if (await this.alreadyCreated(club, dto.id)) return this.one(club, dto.id, now);

    const court = await this.ds
      .getRepository(Court)
      .findOne({ where: { id: dto.courtId, clubId: club.id }, relations: { priceRules: true } });
    if (!court) throw notFound('No encontramos esa cancha.');
    if (!court.active) throw courtInactive();
    const rule = this.ruleFrom(club, court, dto, now);
    this.assertOpen(club, court, rule);

    const created = await this.ds.transaction(async (em) => {
      // El cliente antes que la cancha, como el resto, para no trabarse entre sí. Si hay un choque se deshace.
      const customer = await this.customers.upsertByPhone(
        club.id,
        dto.customerName,
        dto.customerPhone,
        { overwriteName: true },
        em,
      );
      // Lock de la cancha: dos altas simultáneas en la misma cancha no pasan las dos el chequeo de choques.
      await em.findOne(Court, { where: { id: court.id }, lock: { mode: 'pessimistic_write' } });
      // Doble toque: el otro pedido la guardó mientras este esperaba el lock.
      if (await this.alreadyCreated(club, dto.id, em)) return false;
      const clashes = await findClashes(
        em,
        club.id,
        court.id,
        rule,
        club.timezone,
        this.availability.today(club, now),
        now,
      );
      if (clashes.length > 0) throw clashError(clashes, club.timezone);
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
  async end(club: Club, userId: string, id: string, now = new Date()) {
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
        // Una fecha que ya empezaron a jugar (marcaron "Empezó" antes de hora) no se cancela.
        {
          recurringBookingId: id,
          clubId: club.id,
          status: In(ACTIVE_STATUSES),
          startsAt: MoreThan(now),
          startedAt: IsNull(),
        },
        { status: 'cancelled', cancelledAt: now, cancelledBy: 'club', cancelledByUserId: userId },
      );
      await em.update(RecurringConflict, { recurringBookingId: id, resolved: false }, { resolved: true });
      return r.affected ?? 0;
    });
    return { recurringBooking: await this.one(club, id, now), cancelledCount: cancelled };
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
    if (durationMinutes % 15 !== 0) throw badDuration();
    return {
      dayOfWeek: dto.dayOfWeek,
      startMinute: dto.startMinute,
      durationMinutes,
      weeksOfMonth: normalizeWeeks(dto.weeksOfMonth ?? EVERY_WEEK),
      startsOn,
      endsOn,
    };
  }

  /** Que haya alguna fecha y que el turno caiga entero dentro del horario (contempla franjas que cruzan la medianoche). */
  private assertOpen(club: Club, court: Court, rule: RecurringRule) {
    assertHasDates(rule, rule.startsOn, club.timezone);
    assertFitsSchedule(court.priceRules, rule);
  }

  /** Vista del panel de un turno fijo del club (con sus próximas fechas). */
  async one(club: Club, id: string, now = new Date()) {
    const rule = await this.ds.getRepository(RecurringBooking).findOne({
      where: { id, clubId: club.id },
      relations: { customer: true, court: true },
    });
    if (!rule) throw ruleNotFound();
    return (await this.views([rule], club.timezone, now))[0];
  }

  private async views(rules: RecurringBooking[], tz: string, now: Date) {
    const ids = rules.map((r) => r.id);
    if (ids.length === 0) return [];
    const { clubId } = rules[0];
    const [bookings, conflicts, blocks] = await Promise.all([
      this.ds.getRepository(Booking).find({
        where: { recurringBookingId: In(ids), startsAt: MoreThan(now) },
        order: { startsAt: 'ASC' },
      }),
      this.ds.getRepository(RecurringConflict).find({
        where: { recurringBookingId: In(ids), resolved: false, startsAt: MoreThan(now) },
      }),
      this.ds.getRepository(Booking).find({
        // De todo el club: una fecha movida puede estar en otra cancha que la del turno fijo.
        where: { clubId, kind: 'block', status: In(ACTIVE_STATUSES), endsAt: MoreThan(now) },
        select: { id: true, courtId: true, startsAt: true, endsAt: true },
      }),
    ]);
    // Se calcula al leer: si el bloqueo se quita, la fecha vuelve sola a agendarse.
    const ownCourts = new Set(rules.map((r) => r.courtId));
    const ownBlocks = blocks.filter((b) => ownCourts.has(b.courtId));
    const blocked = await findUnscheduledDates(this.ds.manager, clubId, ownBlocks, tz, now);
    return rules.map((r) =>
      recurringBookingView(
        r,
        bookings.filter((b) => b.recurringBookingId === r.id),
        conflicts.filter((c) => c.recurringBookingId === r.id),
        blocked.filter((o) => o.rule.id === r.id),
        blocks,
        tz,
      ),
    );
  }
}
