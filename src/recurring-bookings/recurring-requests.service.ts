import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, MoreThan } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import { clashMessage } from './core/clashes';
import { ruleFromBooking } from './core/rule-from-booking';
import { findClashes } from './recurring-clash-finder';
import { RecurringBooking } from './recurring-booking.entity';
import { RecurringBookingsService } from './recurring-bookings.service';
import { RecurringMaterializerService } from './recurring-materializer.service';

const MAX_CLASH_DETAILS = 20;
/** Tope de la lista de pedidos: si llega spam con números rotativos, no se vuelve una consulta sin fin. */
const MAX_PENDING = 100;
const notPending = () => new ApiError(HttpStatus.CONFLICT, 'NOT_PENDING', 'Este pedido ya no está pendiente.');

/**
 * Pedidos de turno fijo que hace el jugador al reservar por la web ("quiero este horario todas las semanas").
 * Siempre los aprueba el club: aprobar crea el turno fijo con las mismas reglas del alta del panel, y la reserva del
 * pedido pasa a ser su primera fecha.
 */
@Injectable()
export class RecurringRequestsService {
  private readonly logger = new Logger(RecurringRequestsService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly availability: AvailabilityService,
    private readonly recurring: RecurringBookingsService,
    private readonly materializer: RecurringMaterializerService,
    private readonly trust: CustomerTrustService,
  ) {}

  /** Pedidos pendientes de reservas activas que todavía no se jugaron, por fecha. */
  pending(club: Club, now = new Date()) {
    return this.ds.getRepository(Booking).find({
      where: { clubId: club.id, recurringRequest: 'pending', status: In(ACTIVE_STATUSES), startsAt: MoreThan(now) },
      relations: { customer: true },
      order: { startsAt: 'ASC' },
      take: MAX_PENDING,
    });
  }

  /**
   * "Hacerlo fijo". Si alguna fecha futura choca con otro turno fijo, una reserva o un bloqueo, no se crea nada
   * (RECURRING_CLASH). Si la reserva estaba pendiente de aprobación (número nuevo), queda aprobada. Un número
   * bloqueado no puede tener turno fijo (CUSTOMER_BLOCKED): pudo bloquearse después de pedirlo.
   */
  async approve(club: Club, userId: string, bookingId: string, now = new Date()) {
    const ruleId = randomUUID();
    await this.ds.transaction(async (em) => {
      // Mismo orden de locks que "no vino" y la reserva web (cliente → reserva), para no trabarse con ellos.
      const customerId = (await em.findOneBy(Booking, { id: bookingId, clubId: club.id }))?.customerId;
      if (customerId) await this.trust.lock(em, club.id, customerId);
      const b = await em.findOne(Booking, {
        where: { id: bookingId, clubId: club.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!b) throw notFound('No encontramos esa reserva.');
      if (b.recurringRequest !== 'pending' || !ACTIVE_STATUSES.includes(b.status) || b.startsAt <= now)
        throw notPending();
      if (!b.customerId) throw notPending();
      const { tier } = await this.trust.trustOf(club.id, b.customerId, now, em);
      if (tier === 'blocked') {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'CUSTOMER_BLOCKED',
          'Este número está bloqueado. Desbloquealo antes de hacerlo fijo.',
        );
      }

      const rule = ruleFromBooking(b, club.timezone);
      // Lock de la cancha, como en el alta del panel: dos altas a la vez no pasan las dos el chequeo de choques.
      await em.findOne(Court, { where: { id: b.courtId }, lock: { mode: 'pessimistic_write' } });
      const clashes = await findClashes(
        em,
        b.courtId,
        rule,
        club.timezone,
        this.availability.today(club, now),
        now,
        b.id,
      );
      if (clashes.length > 0) {
        throw new ApiError(HttpStatus.CONFLICT, 'RECURRING_CLASH', clashMessage(clashes, club.timezone), {
          clashes: clashes.slice(0, MAX_CLASH_DETAILS),
          total: clashes.length,
        });
      }
      await em.insert(RecurringBooking, {
        id: ruleId,
        clubId: club.id,
        courtId: b.courtId,
        customerId: b.customerId,
        label: null,
        price: null,
        ...rule,
      });
      await em.update(
        Booking,
        { id: b.id },
        {
          recurringBookingId: ruleId,
          recurringRequest: 'approved',
          ...(b.status === 'pending_approval' && { status: 'confirmed', approvedAt: now, approvedByUserId: userId }),
        },
      );
    });

    const saved = await this.ds
      .getRepository(RecurringBooking)
      .findOneOrFail({ where: { id: ruleId }, relations: { club: true } });
    try {
      // La reserva del pedido ya es su primera fecha: el materializador la encuentra y no la duplica.
      await this.materializer.materializeOne(saved, now);
    } catch (e) {
      this.logger.error(
        `Turno fijo ${ruleId}: no se pudieron agendar sus fechas al aprobarlo`,
        e instanceof Error ? e.stack : undefined,
      );
    }
    return {
      booking: await this.load(club, bookingId),
      recurringBooking: await this.recurring.one(club, ruleId, now),
    };
  }

  /** "No": la reserva de ese día sigue en pie. */
  async reject(club: Club, bookingId: string, now = new Date()) {
    const b = await this.ds.getRepository(Booking).findOneBy({ id: bookingId, clubId: club.id });
    if (!b) throw notFound('No encontramos esa reserva.');
    const r = await this.ds.getRepository(Booking).update(
      {
        id: bookingId,
        clubId: club.id,
        recurringRequest: 'pending',
        status: In(ACTIVE_STATUSES),
        startsAt: MoreThan(now),
      },
      { recurringRequest: 'rejected' },
    );
    if (!r.affected) throw notPending();
    return this.load(club, bookingId);
  }

  private load(club: Club, id: string) {
    return this.ds
      .getRepository(Booking)
      .findOneOrFail({ where: { id, clubId: club.id }, relations: { customer: true } });
  }
}
