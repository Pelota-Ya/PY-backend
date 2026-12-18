import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  type DataSource,
  type EntityManager,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThan,
  MoreThanOrEqual,
  Not,
} from 'typeorm';
import { type Actor, audit } from '@/admin/admin-audit.entity';
import { instantToLocalDate } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { notFound } from '@/common/api-error';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { Court } from './court.entity';

/** Lo que se pierde al borrar una cancha: se muestra antes de confirmar y se devuelve al borrar (para avisar). */
export interface CourtDeletion {
  courtName: string;
  /** Turnos ya jugados (o que ya empezaron) que se borran del historial. */
  pastBookings: number;
  /** Turnos por jugar que se cancelan: a estos jugadores se les puede avisar por WhatsApp. */
  upcoming: {
    id: string;
    startsAt: string;
    endsAt: string;
    customerName: string | null;
    customerPhone: string | null;
  }[];
  /** Bloqueos por venir (lluvia, torneo…) que se borran. */
  upcomingBlocks: number;
  /** Turnos fijos activos que dejan de existir. Con el teléfono: al jugador se le avisa que su turno fijo se termina. */
  recurring: {
    id: string;
    dayOfWeek: number;
    startMinute: number;
    label: string | null;
    customerName: string;
    customerPhone: string;
  }[];
}

/**
 * Borrado REAL de una cancha (decidido con el club el 2026-12-08): se van sus horarios, todos sus turnos (jugados y
 * por jugar), bloqueos y turnos fijos. La base lo hace en cascada desde `courts`. No hay vuelta atrás.
 */
@Injectable()
export class CourtDeletionService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  preview(clubId: string, courtId: string, now = new Date()): Promise<CourtDeletion> {
    return this.summary(this.ds.manager, clubId, courtId, now);
  }

  /**
   * Borra y devuelve lo que se borró, leído en la misma transacción (incluye un turno que entró recién). Queda en la
   * auditoría quién la borró y cuánto se perdió: si soporte recibe "¿dónde están mis turnos?", ahí está la respuesta.
   */
  delete(clubId: string, actor: Actor, courtId: string, now = new Date()): Promise<CourtDeletion> {
    return this.ds.transaction(async (em) => {
      // Mismo orden de locks que el editor y el job de turnos fijos (primero las reglas, después la cancha): al revés,
      // Postgres corta uno por deadlock. Con la cancha lockeada, una reserva que entra espera y después falla.
      if (!(await em.existsBy(Court, { id: courtId, clubId }))) throw notFound('No encontramos esa cancha.');
      await em.find(RecurringBooking, {
        select: { id: true },
        where: { courtId, clubId },
        lock: { mode: 'pessimistic_write' },
      });
      const summary = await this.summary(em, clubId, courtId, now, true);
      // El nivel de confianza de los jugadores sale de sus "vino" / "no vino": se guardan antes de borrar los turnos.
      // Un turno que terminó y el job todavía no pasó a "completed" también cuenta como que vino.
      await em.query(
        `INSERT INTO customer_outcomes (club_id, customer_id, outcome, starts_at, marked_at, source)
         SELECT club_id, customer_id, CASE status WHEN 'no_show' THEN 'no_show' ELSE 'attended' END,
                starts_at, no_show_at, source
         FROM bookings
         WHERE court_id = $1 AND club_id = $2 AND kind = 'booking' AND customer_id IS NOT NULL
           AND (status IN ('no_show', 'completed') OR (status = 'confirmed' AND ends_at <= $3))`,
        [courtId, clubId, now],
      );
      // Fechas de turnos fijos de OTRA cancha que se habían pasado a esta: se cancelan como las demás, pero quedan
      // salteadas en su turno fijo. Si se borraran, el job de la noche las volvería a agendar a su hora de siempre.
      await em.query(
        `UPDATE bookings b
         SET court_id = r.court_id, status = 'cancelled', occurrence_moved = false,
             cancelled_at = COALESCE(b.cancelled_at, $3), cancelled_by = COALESCE(b.cancelled_by, 'club'),
             cancelled_by_user_id = CASE WHEN b.cancelled_at IS NULL THEN $4::uuid ELSE b.cancelled_by_user_id END
         FROM recurring_bookings r
         WHERE r.id = b.recurring_booking_id AND r.court_id <> $1
           AND b.court_id = $1 AND b.club_id = $2 AND b.starts_at > $3`,
        [courtId, clubId, now, actor.userId],
      );
      await em.delete(Court, { id: courtId, clubId });
      await audit(em, actor, {
        action: 'court_deleted',
        clubId,
        detail: {
          courtId,
          courtName: summary.courtName,
          pastBookings: summary.pastBookings,
          upcomingBookings: summary.upcoming.length,
          upcomingBlocks: summary.upcomingBlocks,
          recurringBookings: summary.recurring.length,
        },
      });
      return summary;
    });
  }

  private async summary(em: EntityManager, clubId: string, courtId: string, now: Date, lock = false) {
    const court = await em.findOne(Court, {
      where: { id: courtId, clubId },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!court) throw notFound('No encontramos esa cancha.');
    const { timezone } = await em.findOneByOrFail(Club, { id: clubId });
    const today = instantToLocalDate(now, timezone);
    const [pastBookings, upcoming, upcomingBlocks, recurring] = await Promise.all([
      em.countBy(Booking, { courtId, kind: 'booking', status: Not('cancelled'), startsAt: LessThanOrEqual(now) }),
      em.find(Booking, {
        where: { courtId, kind: 'booking', status: In(ACTIVE_STATUSES), startsAt: MoreThan(now) },
        relations: { customer: true },
        order: { startsAt: 'ASC' },
      }),
      em.countBy(Booking, { courtId, kind: 'block', status: In(ACTIVE_STATUSES), endsAt: MoreThan(now) }),
      em.find(RecurringBooking, {
        // Los que ya terminaron (endsOn pasado) no se cuentan: no hay a quién avisarle.
        where: [
          { courtId, active: true, endsOn: IsNull() },
          { courtId, active: true, endsOn: MoreThanOrEqual(today) },
        ],
        relations: { customer: true },
        order: { dayOfWeek: 'ASC', startMinute: 'ASC' },
      }),
    ]);
    return {
      courtName: court.name,
      pastBookings,
      upcoming: upcoming.map((b) => ({
        id: b.id,
        startsAt: b.startsAt.toISOString(),
        endsAt: b.endsAt.toISOString(),
        customerName: b.customer?.name ?? null,
        customerPhone: b.customer?.phoneE164 ?? null,
      })),
      upcomingBlocks,
      recurring: recurring.map((r) => ({
        id: r.id,
        dayOfWeek: r.dayOfWeek,
        startMinute: r.startMinute,
        label: r.label,
        customerName: r.customer.name,
        customerPhone: r.customer.phoneE164,
      })),
    };
  }
}
