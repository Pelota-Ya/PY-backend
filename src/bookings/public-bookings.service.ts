import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, MoreThan, Repository } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { generateManageToken, hashToken } from '@/common/tokens';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { CustomersService } from '@/customers/customers.service';
import { ACTIVE_STATUSES, Booking } from './booking.entity';
import { cancelIfConfirmed, insertBooking } from './booking-insert';

/** El link de gestión deja de funcionar 7 días después del turno (no exponer datos para siempre). */
const TOKEN_TTL_AFTER_END_MS = 7 * 24 * 3600_000;

export interface CreatePublicBookingInput {
  courtId: string;
  startsAt: Date;
  name: string;
  phone: string;
}

@Injectable()
export class PublicBookingsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(Court) private readonly courts: Repository<Court>,
    private readonly availability: AvailabilityService,
    private readonly customers: CustomersService,
  ) {}

  async create(club: Club, input: CreatePublicBookingInput, now = new Date()) {
    const court = await this.courts.findOneBy({ id: input.courtId, clubId: club.id, active: true });
    if (!court) throw notFound('No encontramos esa cancha.');
    // Chequeo previo solo para dar un buen mensaje; la garantía real es la constraint.
    const slot = await this.availability.resolveSlot(club, court, input.startsAt, now);
    const customer = await this.customers.upsertByPhone(club.id, input.name, input.phone, { overwriteName: false });

    const { token, hash } = generateManageToken();
    const booking = await insertBooking(
      this.ds,
      {
        clubId: club.id,
        courtId: court.id,
        customerId: customer.id,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        price: slot.price,
        kind: 'booking',
        source: 'web',
        status: 'confirmed',
        manageTokenHash: hash,
      },
      club.name,
      // Tope por teléfono dentro de la transacción, con lock: dos POST simultáneos no lo pueden superar.
      async (em) => {
        await em.getRepository(Customer).findOne({ where: { id: customer.id }, lock: { mode: 'pessimistic_write' } });
        const active = await em.getRepository(Booking).count({
          where: { customerId: customer.id, status: In(ACTIVE_STATUSES), startsAt: MoreThan(now) },
        });
        if (active >= club.maxActiveBookingsPerPhone) {
          // Sin el número exacto: no confirmar a un tercero cuántos turnos tiene ese teléfono.
          throw new ApiError(
            HttpStatus.UNPROCESSABLE_ENTITY,
            'TOO_MANY_BOOKINGS',
            'Ese celular ya tiene varios turnos reservados en este club. Para más, escribile al club.',
          );
        }
      },
    );
    return { manageToken: token, booking: await this.loadView(booking.id) };
  }

  async findByToken(token: string, now = new Date()) {
    const b = await this.bookings.findOne({
      where: { manageTokenHash: hashToken(token) },
      relations: { court: true, club: true, customer: true },
    });
    if (!b || now.getTime() > b.endsAt.getTime() + TOKEN_TTL_AFTER_END_MS)
      throw notFound('No encontramos esa reserva.');
    return b;
  }

  async cancelByToken(token: string, now = new Date()) {
    const b = await this.findByToken(token, now);
    if (b.status !== 'confirmed')
      throw new ApiError(HttpStatus.CONFLICT, 'NOT_ACTIVE', 'Esta reserva ya no está activa.');
    const limit = new Date(b.startsAt.getTime() - b.club.cancellationHours * 3600_000);
    if (now > limit) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'TOO_LATE_TO_CANCEL',
        `Solo se puede cancelar online hasta ${b.club.cancellationHours} h antes. Escribile al club.`,
      );
    }
    await cancelIfConfirmed(this.ds, b.id, 'customer', now);
    return this.loadView(b.id);
  }

  private loadView(id: string) {
    return this.bookings.findOneOrFail({ where: { id }, relations: { court: true, club: true, customer: true } });
  }
}
