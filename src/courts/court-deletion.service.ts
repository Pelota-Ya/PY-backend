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
import { addLocalDays, instantToLocalDate } from '@/availability/core/local-time';
import { lockFee, recordFeeChange } from '@/billing/club-fees';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { notFound } from '@/common/api-error';
import { occurrencesBetween } from '@/recurring-bookings/occurrences';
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
    /** Turno fijo del que es esta fecha (aunque la hayan movido). Si no está en `recurring`, ese turno fijo sigue. */
    recurringBookingId: string | null;
  }[];
  /** Bloqueos por venir (lluvia, torneo…) que se borran. */
  upcomingBlocks: number;
  /** Turnos fijos activos que dejan de existir. Con el teléfono: al jugador se le avisa que su turno fijo se termina. */
  recurring: {
    id: string;
    dayOfWeek: number;
    startMinute: number;
    /** Qué vez de ese día en el mes le toca (1 a 5). */
    weeksOfMonth: number[];
    endsOn: string | null;
    /**
     * Primera fecha por venir que le toca y nadie agendó, movió ni salteó (YYYY-MM-DD). null: no le queda ninguna
     * además de las de `upcoming`.
     */
    nextDate: string | null;
    /** Fechas que se habían pasado a otra cancha: siguen en pie. */
    kept: { startsAt: string; courtName: string }[];
    /** Se había pasado a otra cancha desde esa fecha (YYYY-MM-DD): ahí el turno fijo sigue. */
    continues: { courtName: string; from: string } | null;
    label: string | null;
    customerName: string;
    customerPhone: string;
  }[];
}

/** Hasta dónde se busca la próxima fecha de un turno fijo: un "5º martes" puede estar a varios meses. */
const NEXT_DATE_DAYS = 372;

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
      const fee = await lockFee(em, clubId);
      await em.delete(Court, { id: courtId, clubId });
      await recordFeeChange(em, clubId, fee);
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
    // Las fechas de esos turnos fijos que ya tienen fila, en cualquier cancha y estado (agendadas, movidas, salteadas).
    const ruleIds = recurring.map((r) => r.id);
    const dates = await em.find(Booking, {
      where: [
        { recurringBookingId: In(ruleIds), occurrenceDate: MoreThanOrEqual(today) },
        { recurringBookingId: In(ruleIds), startsAt: MoreThan(now) },
      ],
      relations: { court: true },
      order: { startsAt: 'ASC' },
    });
    const nextDate = (r: RecurringBooking) => {
      const taken = new Set(dates.filter((b) => b.recurringBookingId === r.id).map((b) => b.occurrenceDate));
      const from = r.startsOn > today ? r.startsOn : today;
      const free = occurrencesBetween(r, from, NEXT_DATE_DAYS, timezone).find(
        (o) => o.startsAt > now && !taken.has(o.date),
      );
      return free?.date ?? null;
    };
    // Al pasar un turno fijo a otra cancha desde una fecha, el editor cierra esta regla el día anterior y crea otra.
    const others = await em.find(RecurringBooking, {
      where: { clubId, courtId: Not(courtId), active: true, customerId: In(recurring.map((r) => r.customerId)) },
      relations: { court: true },
    });
    const continues = ({ endsOn, customerId }: RecurringBooking) => {
      const next = endsOn && others.find((o) => o.customerId === customerId && o.startsOn === addLocalDays(endsOn, 1));
      return next ? { courtName: next.court.name, from: next.startsOn } : null;
    };
    const isKept = (b: Booking) => b.courtId !== courtId && b.startsAt > now && ACTIVE_STATUSES.includes(b.status);
    return {
      courtName: court.name,
      pastBookings,
      upcoming: upcoming.map((b) => ({
        id: b.id,
        startsAt: b.startsAt.toISOString(),
        endsAt: b.endsAt.toISOString(),
        customerName: b.customer?.name ?? null,
        customerPhone: b.customer?.phoneE164 ?? null,
        recurringBookingId: b.recurringBookingId,
      })),
      upcomingBlocks,
      recurring: recurring.map((r) => ({
        id: r.id,
        dayOfWeek: r.dayOfWeek,
        startMinute: r.startMinute,
        weeksOfMonth: r.weeksOfMonth,
        endsOn: r.endsOn,
        nextDate: nextDate(r),
        kept: dates
          .filter((b) => b.recurringBookingId === r.id && isKept(b))
          .map((b) => ({ startsAt: b.startsAt.toISOString(), courtName: b.court.name })),
        continues: continues(r),
        label: r.label,
        customerName: r.customer.name,
        customerPhone: r.customer.phoneE164,
      })),
    };
  }
}
