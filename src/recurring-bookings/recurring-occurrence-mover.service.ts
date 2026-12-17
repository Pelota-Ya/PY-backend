import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import {
  daysBetween,
  instantToLocalDate,
  instantToLocalMinute,
  localDayOfWeek,
  localToInstant,
} from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { generateBookingCode } from '@/common/tokens';
import { Court } from '@/courts/court.entity';
import { assertFitsSchedule } from './assert-fits-schedule';
import { findDateClashes } from './recurring-clash-finder';
import type { MoveDateDto } from './recurring-bookings.dto';
import { RecurringBookingsService } from './recurring-bookings.service';
import { RecurringConflict } from './recurring-conflict.entity';
import { badDuration, clashError, courtInactive } from './recurring-errors';
import { lockOccurrence, occurrenceTransaction } from './recurring-occurrence';

/**
 * "Este lunes vienen a las 22": cambia la hora, la duración o la cancha de una sola fecha. La fecha sigue siendo del
 * turno fijo (mismo `occurrenceDate`), así el job no vuelve a agendar la original. Sirve también para una fecha que
 * todavía no se agendó o que no se pudo agendar porque chocaba.
 */
@Injectable()
export class RecurringOccurrenceMoverService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly availability: AvailabilityService,
    private readonly recurring: RecurringBookingsService,
  ) {}

  async move(club: Club, userId: string | null, id: string, date: string, dto: MoveDateDto, now = new Date()) {
    const tz = club.timezone;
    await occurrenceTransaction(this.ds, async (em) => {
      const { rule, occ, row } = await lockOccurrence(em, club, id, date, now);
      if (row && !ACTIVE_STATUSES.includes(row.status))
        throw new ApiError(
          HttpStatus.CONFLICT,
          'DATE_SKIPPED',
          'Esa fecha está salteada o cancelada. Volvé a agendarla para cambiarle la hora.',
        );

      const from = row ?? occ!;
      const courtId = dto.courtId ?? row?.courtId ?? rule.courtId;
      // Contados desde las 00:00 de la fecha: si ya estaba en la madrugada siguiente, pasan de 1440.
      const startMinute =
        dto.startMinute ??
        instantToLocalMinute(from.startsAt, tz) + daysBetween(date, instantToLocalDate(from.startsAt, tz)) * 1440;
      const durationMinutes =
        dto.durationMinutes ?? Math.round((from.endsAt.getTime() - from.startsAt.getTime()) / 60_000);
      if (durationMinutes % 15 !== 0) throw badDuration();
      const startsAt = localToInstant(date, startMinute, tz);
      const endsAt = localToInstant(date, startMinute + durationMinutes, tz);
      if (startsAt <= now)
        throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'PAST_DATE', 'Esa hora ya pasó. Elegí una más tarde.');

      // Lock de la cancha, como el alta: dos cambios a la vez no pasan los dos el chequeo de choques.
      await em.findOne(Court, { where: { id: courtId, clubId: club.id }, lock: { mode: 'pessimistic_write' } });
      const court = await em.findOne(Court, {
        where: { id: courtId, clubId: club.id },
        relations: { priceRules: true },
      });
      if (!court) throw notFound('No encontramos esa cancha.');
      if (!court.active) throw courtInactive();
      assertFitsSchedule(court.priceRules, { dayOfWeek: localDayOfWeek(date, tz), startMinute, durationMinutes });
      const clashes = await findDateClashes(em, club.id, courtId, { startsAt, endsAt }, tz, now, id);
      if (clashes.length > 0) throw clashError(clashes, tz);

      // Si no cambió nada, el precio de esa fecha sigue congelado.
      const unchanged =
        row?.courtId === courtId &&
        row.startsAt.getTime() === startsAt.getTime() &&
        row.endsAt.getTime() === endsAt.getTime();
      if (unchanged) return;
      const price = rule.price ?? (await this.availability.priceAt(club, courtId, startsAt)) ?? row?.price ?? null;
      // Si la devolvió a su horario de siempre, deja de estar movida.
      const occurrenceMoved = !(
        occ &&
        courtId === rule.courtId &&
        startsAt.getTime() === occ.startsAt.getTime() &&
        endsAt.getTime() === occ.endsAt.getTime()
      );
      // Agendar antes de tiempo una fecha en su horario de siempre no es un cambio: solo si quedó distinta.
      const changed = row !== null || occurrenceMoved;
      const slot = {
        courtId,
        startsAt,
        endsAt,
        price,
        occurrenceMoved,
        ...(changed && { movedAt: now, movedByUserId: userId }),
      };
      if (row) {
        await em.update(Booking, { id: row.id }, slot);
      } else {
        await em.insert(Booking, {
          ...slot,
          clubId: club.id,
          customerId: rule.customerId,
          kind: 'booking',
          source: 'recurring',
          status: 'confirmed',
          code: generateBookingCode(club.name),
          recurringBookingId: id,
          occurrenceDate: date,
        });
        // Si esa fecha tenía un aviso de choque, ya quedó resuelta.
        await em.update(RecurringConflict, { recurringBookingId: id, startsAt: occ!.startsAt }, { resolved: true });
      }
    });
    return this.recurring.one(club, id, now);
  }
}
