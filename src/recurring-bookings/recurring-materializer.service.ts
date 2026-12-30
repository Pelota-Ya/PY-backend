import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, LessThan, MoreThan, Repository } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { instantToLocalDate } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { insertBooking } from '@/bookings/booking-insert';
import { isPgError, PG } from '@/common/api-error';
import { type Occurrence, occurrencesBetween } from './occurrences';
import { RecurringBooking } from './recurring-booking.entity';
import { RecurringConflict } from './recurring-conflict.entity';

export const MATERIALIZE_DAYS = 28;

/** Corre una vez por día: con más horas que estas sin una pasada completa, se salteó una noche. */
const MAX_HOURS_WITHOUT_RUN = 26;

/** La regla se dio de baja o se editó mientras se agendaba: se deja de agendar (la edición agenda las suyas). */
class RuleChanged extends Error {}

/** Si la regla guardada ya no es la que se está agendando (otra cancha, horario, cliente o precio). */
const changed = (live: RecurringBooking, rule: RecurringBooking) =>
  !live.active ||
  live.courtId !== rule.courtId ||
  live.dayOfWeek !== rule.dayOfWeek ||
  live.startMinute !== rule.startMinute ||
  live.durationMinutes !== rule.durationMinutes ||
  live.weeksOfMonth.join() !== rule.weeksOfMonth.join() ||
  live.customerId !== rule.customerId ||
  live.price !== rule.price ||
  live.startsOn !== rule.startsOn ||
  live.endsOn !== rule.endsOn;

export interface MaterializeResult {
  created: number;
  alreadyExisted: number;
  /** Fechas tapadas solo por un bloqueo: no se avisan y se vuelven a intentar cada noche. */
  blocked: number;
  /** Ocurrencias que chocan con otra reserva: no se pisan, quedan en recurring_conflicts. */
  conflicts: { recurringBookingId: string; date: string }[];
  /** Reglas que fallaron por un error inesperado (las demás se procesan igual). */
  failedRules: string[];
}

/** Crea las reservas reales de los turnos fijos para las próximas 4 semanas. Idempotente. */
@Injectable()
export class RecurringMaterializerService {
  private readonly logger = new Logger(RecurringMaterializerService.name);
  /** Última pasada de todos los clubes. En memoria alcanza: al arrancar la API siempre se corre una. */
  private lastRun: { at: Date; ok: boolean } | null = null;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(RecurringBooking) private readonly rules: Repository<RecurringBooking>,
    private readonly availability: AvailabilityService,
  ) {}

  @Cron('0 4 * * *', { timeZone: 'America/Argentina/Buenos_Aires' })
  nightly() {
    return this.runAll();
  }

  /**
   * Pasada de todos los clubes, sin tirar errores. La llaman el cron y `main.ts` al arrancar: si la API estaba caída
   * o dormida a las 4:00, los turnos fijos que faltaban se crean apenas vuelve.
   */
  async runAll(now = new Date()) {
    try {
      const r = await this.materialize(now);
      this.lastRun = { at: now, ok: r.failedRules.length === 0 };
      this.logger.log(
        `Turnos fijos: ${r.created} creados, ${r.alreadyExisted} ya estaban, ${r.blocked} tapados por un bloqueo, ${r.conflicts.length} conflictos, ${r.failedRules.length} reglas con error`,
      );
    } catch (e) {
      this.lastRun = { at: now, ok: false };
      this.logger.error(`Falló la materialización de turnos fijos: ${e instanceof Error ? e.stack : String(e)}`);
    }
  }

  /** false si la última pasada falló (entera o en alguna regla) o si es de hace demasiado: lo mira `/health/jobs`. */
  isUpToDate(now = new Date()): boolean {
    if (!this.lastRun) return false;
    return this.lastRun.ok && now.getTime() - this.lastRun.at.getTime() <= MAX_HOURS_WITHOUT_RUN * 3600_000;
  }

  async materialize(now = new Date(), opts: { clubId?: string } = {}): Promise<MaterializeResult> {
    const result: MaterializeResult = { created: 0, alreadyExisted: 0, blocked: 0, conflicts: [], failedRules: [] };
    const rules = await this.rules.find({
      where: { active: true, ...(opts.clubId ? { clubId: opts.clubId } : {}) },
      relations: { club: true },
    });
    for (const rule of rules) {
      // Un error en una regla no deja sin turnos fijos al resto de los clubes.
      try {
        await this.materializeRule(rule, now, result);
      } catch (e) {
        result.failedRules.push(rule.id);
        this.logger.error(`Turno fijo ${rule.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return result;
  }

  /** Agenda en el momento las fechas de un turno fijo recién creado (sin esperar al job de la noche). */
  async materializeOne(rule: RecurringBooking, now = new Date()): Promise<MaterializeResult> {
    const result: MaterializeResult = { created: 0, alreadyExisted: 0, blocked: 0, conflicts: [], failedRules: [] };
    await this.materializeRule(rule, now, result);
    return result;
  }

  private async materializeRule(rule: RecurringBooking, now: Date, result: MaterializeResult) {
    const tz = rule.club.timezone;
    for (const occ of occurrencesBetween(rule, instantToLocalDate(now, tz), MATERIALIZE_DAYS, tz)) {
      if (occ.startsAt <= now) continue;
      // Existe en cualquier estado (cancelada = el club salteó esa fecha) o a otra hora (la movió): no se vuelve a crear.
      const exists = await this.ds
        .getRepository(Booking)
        .exists({ where: { recurringBookingId: rule.id, occurrenceDate: occ.date } });
      if (exists) {
        result.alreadyExisted++;
        continue;
      }
      const price = rule.price ?? (await this.availability.priceAt(rule.club, rule.courtId, occ.startsAt));
      try {
        await insertBooking(
          this.ds,
          {
            clubId: rule.clubId,
            courtId: rule.courtId,
            customerId: rule.customerId,
            startsAt: occ.startsAt,
            endsAt: occ.endsAt,
            price,
            kind: 'booking',
            source: 'recurring',
            status: 'confirmed',
            recurringBookingId: rule.id,
            occurrenceDate: occ.date,
          },
          rule.club.name,
          // Lock compartido de la regla: si el club la dio de baja o la editó mientras tanto (los dos toman el lock
          // exclusivo), no se agenda nada más con los datos viejos.
          async (em) => {
            const live = await em.findOne(RecurringBooking, {
              where: { id: rule.id },
              lock: { mode: 'pessimistic_read' },
            });
            if (!live || changed(live, rule)) throw new RuleChanged();
          },
        );
        result.created++;
        // Si esa fecha había chocado antes (ej.: un bloqueo que después se borró), el aviso ya no corresponde.
        await this.ds
          .getRepository(RecurringConflict)
          .update({ recurringBookingId: rule.id, startsAt: occ.startsAt, resolved: false }, { resolved: true });
      } catch (e) {
        if (e instanceof RuleChanged) return;
        if (isPgError(e, PG.UNIQUE_VIOLATION)) {
          result.alreadyExisted++;
        } else if (e instanceof HttpException && e.getStatus() === (HttpStatus.CONFLICT as number)) {
          if (await this.onlyBlocked(rule, occ)) {
            result.blocked++;
            // Se borra, no se marca resuelto: si después la tapa otra reserva, tiene que poder avisar.
            await this.ds
              .getRepository(RecurringConflict)
              .delete({ recurringBookingId: rule.id, startsAt: occ.startsAt, resolved: false });
            continue;
          }
          result.conflicts.push({ recurringBookingId: rule.id, date: occ.date });
          await this.ds
            .getRepository(RecurringConflict)
            .createQueryBuilder()
            .insert()
            .values({ clubId: rule.clubId, recurringBookingId: rule.id, startsAt: occ.startsAt })
            .orIgnore()
            .execute();
        } else {
          throw e;
        }
      }
    }
  }

  /** Si lo único que ocupa esa fecha son bloqueos: el club ya sabe que ese día no se juega. */
  private async onlyBlocked(rule: RecurringBooking, occ: Occurrence) {
    const taken = await this.ds.getRepository(Booking).find({
      where: {
        courtId: rule.courtId,
        status: In(ACTIVE_STATUSES),
        startsAt: LessThan(occ.endsAt),
        endsAt: MoreThan(occ.startsAt),
      },
      select: { id: true, kind: true },
    });
    return taken.length > 0 && taken.every((b) => b.kind === 'block');
  }
}
