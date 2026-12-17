import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import type { Club } from '@/clubs/club.entity';
import { ApiError } from '@/common/api-error';
import { generateBookingCode } from '@/common/tokens';
import { Court } from '@/courts/court.entity';
import { findDateClashes } from './recurring-clash-finder';
import { RecurringBookingsService } from './recurring-bookings.service';
import { RecurringConflict } from './recurring-conflict.entity';
import { clashError, courtInactive } from './recurring-errors';
import { lockOccurrence, occurrenceTransaction } from './recurring-occurrence';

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
  async skip(club: Club, userId: string, id: string, date: string, now = new Date()) {
    await this.ds.transaction(async (em) => {
      const { rule, occ, row } = await lockOccurrence(em, club, id, date, now);
      if (row && ACTIVE_STATUSES.includes(row.status)) {
        await em.update(
          Booking,
          { id: row.id, status: In(ACTIVE_STATUSES) },
          { status: 'cancelled', cancelledAt: now, cancelledBy: 'club', cancelledByUserId: userId },
        );
      } else if (!row && occ) {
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
          cancelledByUserId: userId,
          recurringBookingId: rule.id,
          occurrenceDate: date,
        });
      }
      if (occ)
        await em.update(RecurringConflict, { recurringBookingId: id, startsAt: occ.startsAt }, { resolved: true });
    });
    return this.recurring.one(club, id, now);
  }

  /**
   * Deshace "saltear": la fecha vuelve a quedar agendada si sigue libre (si estaba movida, a la hora a la que la
   * habían movido). Si alguien ocupó el hueco no cambia nada y dice con qué choca. Solo para salteadas del propio
   * turno fijo (no una reserva web que canceló el jugador).
   */
  async unskip(club: Club, id: string, date: string, now = new Date()) {
    await occurrenceTransaction(this.ds, (em) => this.reactivate(em, club, id, date, now));
    return this.recurring.one(club, id, now);
  }

  private async reactivate(em: EntityManager, club: Club, id: string, date: string, now: Date) {
    const { rule, occ, row } = await lockOccurrence(em, club, id, date, now);
    if (!row || row.status !== 'cancelled' || row.source !== 'recurring' || row.cancelledBy !== 'club')
      throw new ApiError(HttpStatus.CONFLICT, 'NOT_SKIPPED', 'Esa fecha no está salteada.');
    const slot = row.occurrenceMoved
      ? { courtId: row.courtId, startsAt: row.startsAt, endsAt: row.endsAt }
      : { courtId: rule.courtId, startsAt: occ!.startsAt, endsAt: occ!.endsAt };

    // Lock de la cancha, como el alta: dos cambios a la vez en la cancha no pasan los dos el chequeo de choques.
    const court = await em.findOne(Court, {
      where: { id: slot.courtId, clubId: club.id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!court?.active) throw courtInactive();
    const clashes = await findDateClashes(em, club.id, slot.courtId, slot, club.timezone, now, id);
    if (clashes.length > 0) throw clashError(clashes, club.timezone);

    const price = rule.price ?? (await this.availability.priceAt(club, slot.courtId, slot.startsAt)) ?? row.price;
    await em.update(
      Booking,
      { id: row.id },
      {
        ...slot,
        customerId: rule.customerId,
        price,
        status: 'confirmed',
        cancelledAt: null,
        cancelledBy: null,
        cancelledByUserId: null,
        code: row.code ?? generateBookingCode(club.name),
      },
    );
  }
}
