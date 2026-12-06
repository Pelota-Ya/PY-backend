import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { addLocalDays, isValidLocalDate } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { slotTaken } from '@/bookings/booking-insert';
import type { Club } from '@/clubs/club.entity';
import { ApiError, isPgError, PG } from '@/common/api-error';
import { generateBookingCode } from '@/common/tokens';
import { Court } from '@/courts/court.entity';
import { occurrencesBetween, type Occurrence } from './occurrences';
import { findClashes } from './recurring-clash-finder';
import { RecurringBooking } from './recurring-booking.entity';
import { RecurringBookingsService } from './recurring-bookings.service';
import { RecurringConflict } from './recurring-conflict.entity';
import { clashError, notActive, ruleNotFound } from './recurring-errors';

const error = (status: HttpStatus, code: string, message: string) => new ApiError(status, code, message);
/** Hasta dónde se puede saltear una fecha. */
const SKIP_MAX_DAYS = 366;
/** Reintentos si choca el código corto al reactivar (muy improbable). */
const CODE_ATTEMPTS = 3;

/**
 * Fechas sueltas de un turno fijo: saltear una ("este martes no vienen") y deshacerlo. Las dos toman el lock de la
 * regla, así no se cruzan con una edición, una baja o el job de la noche.
 */
@Injectable()
export class RecurringDatesService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly availability: AvailabilityService,
    private readonly recurring: RecurringBookingsService,
  ) {}

  /**
   * Saltea una fecha. Si ya estaba agendada se cancela; si todavía no, se guarda cancelada (sin código: nunca fue un
   * turno) para que el job no la cree. Si esa fecha tenía un aviso de choque, queda resuelto.
   */
  async skip(club: Club, id: string, date: string, now = new Date()) {
    await this.ds.transaction(async (em) => {
      const { rule, occ } = await this.lockOccurrence(em, club, id, date, now);
      if (date > addLocalDays(this.availability.today(club, now), SKIP_MAX_DAYS))
        throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_FAR', 'Se pueden saltear fechas de hasta un año adelante.');
      const existing = await em.findOneBy(Booking, { recurringBookingId: id, startsAt: occ.startsAt });
      if (existing && ACTIVE_STATUSES.includes(existing.status)) {
        await em.update(
          Booking,
          { id: existing.id, status: In(ACTIVE_STATUSES) },
          { status: 'cancelled', cancelledAt: now, cancelledBy: 'club' },
        );
      } else if (!existing) {
        // El lock de la regla frena al job (que la lee con lock compartido antes de agendar): no se cruzan.
        await em.insert(Booking, {
          clubId: club.id,
          courtId: rule.courtId,
          customerId: rule.customerId,
          startsAt: occ.startsAt,
          endsAt: occ.endsAt,
          price: rule.price,
          kind: 'booking',
          source: 'recurring',
          status: 'cancelled',
          cancelledAt: now,
          cancelledBy: 'club',
          recurringBookingId: rule.id,
        });
      }
      await em.update(RecurringConflict, { recurringBookingId: id, startsAt: occ.startsAt }, { resolved: true });
    });
    return this.recurring.one(club, id, now);
  }

  /**
   * Deshace "saltear": la fecha vuelve a quedar agendada si sigue libre. Si alguien ocupó el hueco no cambia nada y
   * dice con qué choca. Solo para salteadas del propio turno fijo (no una reserva web que canceló el jugador).
   */
  async unskip(club: Club, id: string, date: string, now = new Date()) {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.ds.transaction((em) => this.reactivate(em, club, id, date, now));
        return this.recurring.one(club, id, now);
      } catch (e) {
        if (isPgError(e, PG.EXCLUSION_VIOLATION)) throw slotTaken();
        const codeTaken =
          isPgError(e, PG.UNIQUE_VIOLATION) && (e as { constraint?: string }).constraint === 'bookings_club_code_uq';
        if (!codeTaken || attempt >= CODE_ATTEMPTS) throw e;
      }
    }
  }

  private async reactivate(em: EntityManager, club: Club, id: string, date: string, now: Date) {
    const { rule, occ } = await this.lockOccurrence(em, club, id, date, now);
    const skipped = await em.findOneBy(Booking, { recurringBookingId: id, startsAt: occ.startsAt });
    if (!skipped || skipped.status !== 'cancelled' || skipped.source !== 'recurring' || skipped.cancelledBy !== 'club')
      throw error(HttpStatus.CONFLICT, 'NOT_SKIPPED', 'Esa fecha no está salteada.');

    // Lock de la cancha, como el alta: dos cambios a la vez en la cancha no pasan los dos el chequeo de choques.
    await em.findOne(Court, { where: { id: rule.courtId }, lock: { mode: 'pessimistic_write' } });
    const clashes = await findClashes(
      em,
      rule.courtId,
      { ...rule, startsOn: date, endsOn: date },
      club.timezone,
      this.availability.today(club, now),
      now,
      { ignoreRecurringId: id },
    );
    if (clashes.length > 0) throw clashError(clashes, club.timezone);

    const price = rule.price ?? (await this.availability.priceAt(club, rule.courtId, occ.startsAt)) ?? skipped.price;
    await em.update(
      Booking,
      { id: skipped.id },
      {
        courtId: rule.courtId,
        endsAt: occ.endsAt,
        customerId: rule.customerId,
        price,
        status: 'confirmed',
        cancelledAt: null,
        cancelledBy: null,
        code: skipped.code ?? generateBookingCode(club.name),
      },
    );
  }

  /** La regla con lock exclusivo y la fecha pedida, validada (que le toque a este turno fijo y que no haya pasado). */
  private async lockOccurrence(
    em: EntityManager,
    club: Club,
    id: string,
    date: string,
    now: Date,
  ): Promise<{ rule: RecurringBooking; occ: Occurrence }> {
    if (!isValidLocalDate(date)) throw error(HttpStatus.BAD_REQUEST, 'BAD_DATE', 'La fecha no es válida.');
    const rule = await em.findOne(RecurringBooking, {
      where: { id, clubId: club.id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!rule) throw ruleNotFound();
    if (!rule.active) throw notActive();
    const [occ] = occurrencesBetween(rule, date, 1, club.timezone);
    if (!occ)
      throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'NOT_AN_OCCURRENCE', 'Ese día no le toca a este turno fijo.');
    if (occ.startsAt <= now) throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'PAST_DATE', 'Esa fecha ya pasó.');
    return { rule, occ };
  }
}
