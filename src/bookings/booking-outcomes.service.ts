import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, MoreThan } from 'typeorm';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import { Booking, type BookingStatus } from './booking.entity';

/** "No vino" solo se puede marcar en un turno que ya empezó y de hasta 7 días atrás. */
export const NO_SHOW_MAX_AGE_DAYS = 7;

const notActive = () =>
  new ApiError(HttpStatus.CONFLICT, 'NOT_ACTIVE', 'Este turno cambió de estado. Actualizá la agenda.');

/**
 * Lo que el encargado decide sobre un turno: si el jugador vino o no, y si aprueba una reserva pendiente.
 * Todas las transiciones son condicionales (UPDATE … WHERE status = …): dos encargados a la vez no se pisan.
 */
@Injectable()
export class BookingOutcomesService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly trust: CustomerTrustService,
  ) {}

  /** Strike para el número: si era conocido vuelve a nuevo; con 2 en 90 días queda bloqueado para la web. */
  async markNoShow(club: Club, bookingId: string, now = new Date()) {
    const b = await this.find(this.ds.manager, club, bookingId);
    if (b.kind !== 'booking' || !b.customerId) {
      throw new ApiError(HttpStatus.BAD_REQUEST, 'NOT_A_BOOKING', 'Los bloqueos no tienen cliente.');
    }
    if (b.startsAt > now) {
      throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'NOT_STARTED', 'Todavía no empezó el turno.');
    }
    if (now.getTime() - b.startsAt.getTime() > NO_SHOW_MAX_AGE_DAYS * 24 * 3600_000) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'TOO_OLD',
        `Solo se puede marcar "no vino" hasta ${NO_SHOW_MAX_AGE_DAYS} días después del turno.`,
      );
    }
    const customerId = b.customerId;
    // Mismo lock que la reserva web del número: no se cruza con una reserva que se está creando con el nivel viejo.
    return this.ds.transaction(async (em) => {
      await this.trust.lock(em, club.id, customerId);
      return this.transition(em, club, b.id, ['confirmed', 'completed'], { status: 'no_show', noShowAt: now });
    });
  }

  /**
   * Deshace un "no vino" marcado por error. Queda como jugado: el turno ya empezó (no se puede marcar "no vino" antes),
   * así que no vuelve a ocupar la cancha ni puede chocar con algo cargado mientras tanto.
   */
  async markAttended(club: Club, bookingId: string) {
    await this.find(this.ds.manager, club, bookingId);
    return this.transition(this.ds.manager, club, bookingId, ['no_show'], { status: 'completed', noShowAt: null });
  }

  /** Se puede aprobar mientras el turno no empezó (aunque haya pasado el plazo, si el job todavía no la canceló). */
  async approve(club: Club, userId: string, bookingId: string, now = new Date()) {
    await this.find(this.ds.manager, club, bookingId);
    return this.transition(
      this.ds.manager,
      club,
      bookingId,
      ['pending_approval'],
      { status: 'confirmed', approvedAt: now, approvedByUserId: userId },
      now,
    );
  }

  async reject(club: Club, bookingId: string, now = new Date()) {
    await this.find(this.ds.manager, club, bookingId);
    return this.transition(this.ds.manager, club, bookingId, ['pending_approval'], {
      status: 'cancelled',
      cancelledAt: now,
      cancelledBy: 'club',
    });
  }

  private async find(em: EntityManager, club: Club, bookingId: string) {
    const b = await em.getRepository(Booking).findOneBy({ id: bookingId, clubId: club.id });
    if (!b) throw notFound('No encontramos esa reserva.');
    return b;
  }

  /** UPDATE condicional al estado (y, si se pasa `notStartedAt`, a que el turno no haya empezado). */
  private async transition(
    em: EntityManager,
    club: Club,
    id: string,
    from: BookingStatus[],
    patch: Partial<Booking>,
    notStartedAt?: Date,
  ) {
    const repo = em.getRepository(Booking);
    const where = { id, clubId: club.id, status: In(from), ...(notStartedAt && { startsAt: MoreThan(notStartedAt) }) };
    const r = await repo.update(where, patch);
    if (r.affected !== 1) throw notActive();
    return repo.findOneOrFail({ where: { id }, relations: { customer: true } });
  }
}
