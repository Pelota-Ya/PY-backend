import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { findUnscheduledDates, ruleClash } from '@/recurring-bookings/recurring-clash-finder';
import { clashError, courtInactive } from '@/recurring-bookings/recurring-errors';
import { occurrenceTransaction } from '@/recurring-bookings/recurring-occurrence';
import { Booking } from './booking.entity';

export interface MoveBookingInput {
  courtId: string;
  startsAt: Date;
  endsAt: Date;
}

const error = (status: HttpStatus, code: string, message: string) => new ApiError(status, code, message);

/**
 * "Pasame al jueves a las 22": cambia el día, la hora, la duración o la cancha de un turno sin cancelarlo (sigue
 * siendo la misma reserva: mismo código, mismo cliente y mismo link del jugador). Las mismas reglas que un turno
 * cargado a mano: dentro del horario de la cancha, sin pisar otro turno (la constraint) ni una fecha de un turno fijo
 * que todavía no se agendó. Una fecha de un turno fijo se cambia por su lado (`RecurringOccurrenceMoverService`).
 *
 * Precio: si tenía el de la franja (siempre, si es web), pasa al de la franja nueva; si el encargado le puso otro a
 * mano, se mantiene.
 */
@Injectable()
export class BookingMoverService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly availability: AvailabilityService,
  ) {}

  async move(club: Club, userId: string | null, bookingId: string, input: MoveBookingInput, now = new Date()) {
    const minutes = (input.endsAt.getTime() - input.startsAt.getTime()) / 60_000;
    if (minutes <= 0 || minutes % 15 !== 0 || minutes > 24 * 60)
      throw error(
        HttpStatus.BAD_REQUEST,
        'BAD_RANGE',
        'La duración tiene que ser múltiplo de 15 minutos y de hasta 24 horas.',
      );
    if (input.startsAt <= now)
      throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'PAST_DATE', 'Esa hora ya pasó. Elegí una más tarde.');

    await occurrenceTransaction(this.ds, async (em) => {
      const found = await em.findOneBy(Booking, { id: bookingId, clubId: club.id });
      if (!found) throw notFound('No encontramos esa reserva.');
      // Locks de cliente, cancha y reserva, en el orden del alta manual y la reserva web: dos cambios a la vez (o un
      // cambio y una reserva nueva) no pasan los dos el chequeo de turnos fijos.
      if (found.customerId)
        await em.findOne(Customer, { where: { id: found.customerId }, lock: { mode: 'for_no_key_update' } });
      await em.findOne(Court, { where: { id: input.courtId, clubId: club.id }, lock: { mode: 'for_no_key_update' } });
      const b = await em.findOneOrFail(Booking, { where: { id: found.id }, lock: { mode: 'pessimistic_write' } });

      if (b.kind !== 'booking')
        throw error(HttpStatus.BAD_REQUEST, 'NOT_A_BOOKING', 'Un bloqueo no se cambia: desbloquealo y cargá otro.');
      if (b.recurringBookingId)
        throw error(
          HttpStatus.CONFLICT,
          'IS_RECURRING',
          'Es una fecha de un turno fijo: cambiala con "Cambiar solo esta fecha".',
        );
      if (b.status !== 'confirmed')
        throw error(HttpStatus.CONFLICT, 'NOT_ACTIVE', 'Solo se puede cambiar un turno confirmado.');
      if (b.startedAt || b.startsAt <= now)
        throw error(HttpStatus.CONFLICT, 'ALREADY_STARTED', 'Ese turno ya empezó: no se puede cambiar.');

      const court = await em.findOne(Court, { where: { id: input.courtId, clubId: club.id } });
      if (!court) throw notFound('No encontramos esa cancha.');
      // Dentro de su misma cancha desactivada sí se puede reacomodar (el turno ya estaba ahí).
      if (!court.active && court.id !== b.courtId) throw courtInactive();

      const unchanged =
        b.courtId === input.courtId &&
        b.startsAt.getTime() === input.startsAt.getTime() &&
        b.endsAt.getTime() === input.endsAt.getTime();
      if (unchanged) return;

      // Abierta al empezar y en su último minuto (las franjas de una cancha son continuas).
      const [newPrice, endPrice, oldPrice, oldSlotPrice] = await Promise.all([
        this.availability.priceFor(club, court.id, input.startsAt, input.endsAt),
        this.availability.priceAt(club, court.id, new Date(input.endsAt.getTime() - 60_000)),
        this.availability.priceFor(club, b.courtId, b.startsAt, b.endsAt),
        this.availability.priceAt(club, b.courtId, b.startsAt),
      ]);
      if (newPrice === null || endPrice === null)
        throw error(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'OUTSIDE_HOURS',
          'La cancha está cerrada en ese horario. Revisá el día, la hora y la duración.',
        );

      const clashes = await findUnscheduledDates(em, club.id, [input], club.timezone, now);
      if (clashes.length > 0)
        throw clashError(
          clashes.map((c) => ruleClash(c.rule)),
          club.timezone,
        );

      // Una reserva web siempre tiene el precio de las franjas (congelado al reservar). Una manual, si coincide con el
      // de su horario viejo (sumando sus tramos, o el de un solo turno, como se cobraba antes); si no, el encargado le
      // puso otro y se respeta. El precio nuevo suma cada tramo: estirarlo de 60 a 120 min cuesta dos turnos.
      const fromRule = b.source === 'web' || b.price === null || b.price === oldPrice || b.price === oldSlotPrice;
      const price = fromRule ? newPrice : b.price;
      // Si se pisa con otro turno, la constraint lo frena (SLOT_TAKEN). La propia reserva no se tapa a sí misma.
      await em.update(
        Booking,
        { id: b.id },
        {
          courtId: court.id,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          price,
          movedAt: now,
          movedByUserId: userId,
        },
      );
    });
    return this.ds.getRepository(Booking).findOneOrFail({ where: { id: bookingId }, relations: { customer: true } });
  }
}
