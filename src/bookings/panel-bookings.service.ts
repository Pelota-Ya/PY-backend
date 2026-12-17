import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { instantToLocalDate } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { CustomersService } from '@/customers/customers.service';
import { findUnscheduledDates, ruleClash } from '@/recurring-bookings/recurring-clash-finder';
import { clashError } from '@/recurring-bookings/recurring-errors';
import { Booking } from './booking.entity';
import { cancelIfActive, insertBooking } from './booking-insert';

export interface ManualBookingInput {
  kind: 'booking' | 'block';
  courtId: string;
  startsAt: Date;
  endsAt: Date;
  customerName?: string;
  customerPhone?: string;
  price?: number;
  blockReason?: string;
}

@Injectable()
export class PanelBookingsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(Court) private readonly courts: Repository<Court>,
    private readonly availability: AvailabilityService,
    private readonly customers: CustomersService,
  ) {}

  /**
   * Turno cargado por el encargado (teléfono, mostrador) o bloqueo. Duración libre en múltiplos de 15 min.
   * - Nunca en un día pasado (hoy sí, aunque ya haya empezado: el encargado anota lo que se jugó).
   * - Un turno tiene que caer entero dentro del horario de la cancha (sus franjas). Un bloqueo puede ir en cualquier
   *   horario: no ocupa nada que se pueda reservar.
   * - Nunca se pisa con otro turno o bloqueo: lo garantiza la constraint (SLOT_TAKEN).
   * - Tampoco con una fecha de un turno fijo que el job todavía no agendó (RECURRING_CLASH), igual que en su alta.
   */
  async createManual(club: Club, userId: string | null, input: ManualBookingInput, now = new Date()) {
    const court = await this.courts.findOneBy({ id: input.courtId, clubId: club.id });
    if (!court) throw notFound('No encontramos esa cancha.');
    const minutes = (input.endsAt.getTime() - input.startsAt.getTime()) / 60_000;
    if (minutes <= 0 || minutes % 15 !== 0 || minutes > 24 * 60) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'BAD_RANGE',
        'La duración tiene que ser múltiplo de 15 minutos y de hasta 24 horas.',
      );
    }
    if (instantToLocalDate(input.startsAt, club.timezone) < this.availability.today(club, now)) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'PAST_DATE',
        'No se pueden cargar turnos en días que ya pasaron.',
      );
    }

    let customerId: string | null = null;
    let price: number | null = null;
    if (input.kind === 'booking') {
      if (!input.customerName || !input.customerPhone) {
        throw new ApiError(HttpStatus.BAD_REQUEST, 'CUSTOMER_REQUIRED', 'Cargá nombre y celular del cliente.');
      }
      customerId = (
        await this.customers.upsertByPhone(club.id, input.customerName, input.customerPhone, { overwriteName: true })
      ).id;
      // Abierta al empezar y en su último minuto (las franjas de una cancha son continuas).
      const [rangePrice, endPrice] = await Promise.all([
        this.availability.priceFor(club, court.id, input.startsAt, input.endsAt),
        this.availability.priceAt(club, court.id, new Date(input.endsAt.getTime() - 60_000)),
      ]);
      if (rangePrice === null || endPrice === null) {
        throw new ApiError(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'OUTSIDE_HOURS',
          'La cancha está cerrada en ese horario. Revisá la hora y la duración.',
        );
      }
      // Sin precio explícito, el de las franjas: un turno de 120 min en una cancha de 60 cuesta dos (no $0).
      price = input.price ?? rangePrice;
    }

    const booking = await insertBooking(
      this.ds,
      {
        clubId: club.id,
        courtId: court.id,
        customerId,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        price,
        kind: input.kind,
        source: 'manual',
        status: 'confirmed',
        blockReason: input.kind === 'block' ? (input.blockReason ?? null) : null,
        createdByUserId: userId,
      },
      club.name,
      async (em) => {
        // Locks de cliente y cancha, en ese orden, como el alta de un turno fijo: no pasan las dos el chequeo a la vez.
        if (customerId) await em.findOne(Customer, { where: { id: customerId }, lock: { mode: 'for_no_key_update' } });
        // Sin FOR UPDATE: se trabaría (40P01) con el INSERT simultáneo de una reserva web, que también toca la cancha por la FK.
        await em.findOne(Court, { where: { id: court.id }, lock: { mode: 'for_no_key_update' } });
        const clashes = await findUnscheduledDates(em, club.id, [input], club.timezone, now);
        if (clashes.length > 0)
          throw clashError(
            clashes.map((c) => ruleClash(c.rule)),
            club.timezone,
          );
      },
    );
    return this.bookings.findOneOrFail({ where: { id: booking.id }, relations: { customer: true } });
  }

  async cancel(club: Club, userId: string, bookingId: string, now = new Date()) {
    const b = await this.bookings.findOneBy({ id: bookingId, clubId: club.id });
    if (!b) throw notFound('No encontramos esa reserva.');
    await cancelIfActive(this.ds, b.id, 'club', now, userId);
    return this.bookings.findOneOrFail({ where: { id: b.id }, relations: { customer: true } });
  }
}
