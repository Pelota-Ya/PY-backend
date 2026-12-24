import { instantToLocalDate } from '@/availability/core/local-time';
import type { Booking } from '@/bookings/booking.entity';
import type { Occurrence } from './occurrences';
import type { RecurringBooking } from './recurring-booking.entity';
import type { RecurringConflict } from './recurring-conflict.entity';
import { unskipSlot } from './recurring-occurrence';

/** Próxima fecha de un turno fijo: agendada, salteada por el club, tapada por un bloqueo o sin agendar porque chocaba. */
export interface UpcomingDate {
  /** Qué fecha del turno fijo es (AAAA-MM-DD): la que se manda para saltearla o moverla. */
  date: string;
  startsAt: string;
  endsAt: string;
  courtId: string;
  status: 'booked' | 'skipped' | 'blocked' | 'conflict';
  bookingId: string | null;
  conflictId: string | null;
  /** El encargado cambió solo esta fecha. */
  moved: boolean;
  /** Un bloqueo tapa esa fecha. En una salteada: no se puede volver a agendar hasta que lo quiten. */
  courtBlocked: boolean;
}

/** Lo que ve el panel de un turno fijo. Necesita `customer` y `court` cargados. */
export function recurringBookingView(
  r: RecurringBooking,
  bookings: Booking[],
  conflicts: RecurringConflict[],
  /** Fechas sin agendar que tapa un bloqueo. */
  blocked: Occurrence[],
  /** Bloqueos activos del club. */
  blocks: Pick<Booking, 'courtId' | 'startsAt' | 'endsAt'>[],
  tz: string,
) {
  // Una fecha que ya tiene reserva no se muestra además como choque (aviso viejo de antes de que se liberara).
  const booked = new Set(bookings.map((b) => b.occurrenceDate));
  const conflicted = new Set(conflicts.map((c) => instantToLocalDate(c.startsAt, tz)));
  const underBlock = (b: Booking) => {
    const slot = unskipSlot(r, b, tz);
    return (
      slot !== null &&
      blocks.some((x) => x.courtId === slot.courtId && x.startsAt < slot.endsAt && x.endsAt > slot.startsAt)
    );
  };
  const upcoming: UpcomingDate[] = [
    ...bookings.map((b): UpcomingDate => ({
      date: b.occurrenceDate!,
      startsAt: b.startsAt.toISOString(),
      endsAt: b.endsAt.toISOString(),
      courtId: b.courtId,
      status: b.status === 'cancelled' ? 'skipped' : 'booked',
      bookingId: b.id,
      conflictId: null,
      moved: b.occurrenceMoved,
      courtBlocked: b.status === 'cancelled' && underBlock(b),
    })),
    ...conflicts
      .filter((c) => !booked.has(instantToLocalDate(c.startsAt, tz)))
      .map((c): UpcomingDate => ({
        date: instantToLocalDate(c.startsAt, tz),
        startsAt: c.startsAt.toISOString(),
        endsAt: new Date(c.startsAt.getTime() + r.durationMinutes * 60_000).toISOString(),
        courtId: r.courtId,
        status: 'conflict',
        bookingId: null,
        conflictId: c.id,
        moved: false,
        courtBlocked: false,
      })),
    ...blocked
      .filter((o) => !conflicted.has(o.date))
      .map((o): UpcomingDate => ({
        date: o.date,
        startsAt: o.startsAt.toISOString(),
        endsAt: o.endsAt.toISOString(),
        courtId: r.courtId,
        status: 'blocked',
        bookingId: null,
        conflictId: null,
        moved: false,
        courtBlocked: true,
      })),
  ].sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  return {
    id: r.id,
    courtId: r.courtId,
    courtName: r.court.name,
    dayOfWeek: r.dayOfWeek,
    startMinute: r.startMinute,
    durationMinutes: r.durationMinutes,
    weeksOfMonth: r.weeksOfMonth,
    label: r.label,
    price: r.price,
    startsOn: r.startsOn,
    endsOn: r.endsOn,
    active: r.active,
    customer: { id: r.customer.id, name: r.customer.name, phone: r.customer.phoneE164 },
    upcoming,
  };
}
