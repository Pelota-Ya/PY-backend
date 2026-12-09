import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { And, DataSource, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { instantToLocalDate, isValidLocalDate } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { CustomersService } from '@/customers/customers.service';
import { RecurringConflict } from '@/recurring-bookings/recurring-conflict.entity';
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
    @InjectRepository(RecurringConflict) private readonly conflicts: Repository<RecurringConflict>,
    private readonly availability: AvailabilityService,
    private readonly customers: CustomersService,
  ) {}

  /**
   * Agenda de la JORNADA `date`: horarios de las franjas que abren ese día + reservas y bloqueos que empiezan
   * dentro de la jornada (la madrugada de una franja nocturna queda en el día en que abrió, no en el siguiente).
   */
  async agenda(club: Club, date: string) {
    if (!isValidLocalDate(date)) throw new ApiError(HttpStatus.BAD_REQUEST, 'BAD_DATE', 'La fecha no es válida.');
    const days = await this.availability.day(club, date, { ignoreLead: true });
    const { from, to } = this.availability.journeyWindow(
      club,
      date,
      days.map((d) => d.court),
    );
    const [bookings, conflicts] = await Promise.all([
      this.bookings.find({
        where: { clubId: club.id, startsAt: And(MoreThanOrEqual(from), LessThan(to)) },
        relations: { customer: true },
        order: { startsAt: 'ASC' },
      }),
      this.conflicts.find({
        where: { clubId: club.id, resolved: false, startsAt: And(MoreThanOrEqual(from), LessThan(to)) },
        relations: { recurringBooking: { customer: true } },
      }),
    ]);
    return { days, bookings, conflicts };
  }

  /**
   * Turno cargado por el encargado (teléfono, mostrador) o bloqueo. Duración libre en múltiplos de 15 min.
   * - Nunca en un día pasado (hoy sí, aunque ya haya empezado: el encargado anota lo que se jugó).
   * - Un turno tiene que caer entero dentro del horario de la cancha (sus franjas). Un bloqueo puede ir en cualquier
   *   horario: no ocupa nada que se pueda reservar.
   * - Nunca se pisa con otro turno o bloqueo: lo garantiza la constraint (SLOT_TAKEN).
   */
  async createManual(club: Club, userId: string | null, input: ManualBookingInput, now = new Date()) {
    const court = await this.courts.findOneBy({ id: input.courtId, clubId: club.id });
    if (!court) throw notFound('No encontramos esa cancha.');
    const minutes = (input.endsAt.getTime() - input.startsAt.getTime()) / 60_000;
    if (minutes <= 0 || minutes % 15 !== 0) {
      throw new ApiError(HttpStatus.BAD_REQUEST, 'BAD_RANGE', 'La duración tiene que ser de 15 minutos o múltiplos.');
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
      const [startPrice, endPrice] = await Promise.all([
        this.availability.priceAt(club, court.id, input.startsAt),
        this.availability.priceAt(club, court.id, new Date(input.endsAt.getTime() - 60_000)),
      ]);
      if (startPrice === null || endPrice === null) {
        throw new ApiError(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'OUTSIDE_HOURS',
          'La cancha está cerrada en ese horario. Revisá la hora y la duración.',
        );
      }
      // Sin precio explícito, el de la franja (no $0).
      price = input.price ?? startPrice;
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
    );
    return this.bookings.findOneOrFail({ where: { id: booking.id }, relations: { customer: true } });
  }

  async cancel(club: Club, bookingId: string, now = new Date()) {
    const b = await this.bookings.findOneBy({ id: bookingId, clubId: club.id });
    if (!b) throw notFound('No encontramos esa reserva.');
    await cancelIfActive(this.ds, b.id, 'club', now);
    return this.bookings.findOneOrFail({ where: { id: b.id }, relations: { customer: true } });
  }
}
