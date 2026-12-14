import type { Booking } from '@/bookings/booking.entity';
import type { RecurringBooking } from './recurring-booking.entity';
import type { RecurringConflict } from './recurring-conflict.entity';

/** Próxima fecha de un turno fijo: agendada, salteada por el club o sin agendar porque chocaba. */
export interface UpcomingDate {
  startsAt: string;
  status: 'booked' | 'skipped' | 'conflict';
  bookingId: string | null;
  conflictId: string | null;
}

/** Lo que ve el panel de un turno fijo. Necesita `customer` y `court` cargados. */
export function recurringBookingView(r: RecurringBooking, bookings: Booking[], conflicts: RecurringConflict[]) {
  // Una fecha que ya tiene reserva no se muestra además como choque (aviso viejo de antes de que se liberara).
  const booked = new Set(bookings.map((b) => b.startsAt.getTime()));
  const upcoming: UpcomingDate[] = [
    ...bookings.map((b): UpcomingDate => ({
      startsAt: b.startsAt.toISOString(),
      status: b.status === 'cancelled' ? 'skipped' : 'booked',
      bookingId: b.id,
      conflictId: null,
    })),
    ...conflicts
      .filter((c) => !booked.has(c.startsAt.getTime()))
      .map((c): UpcomingDate => ({
        startsAt: c.startsAt.toISOString(),
        status: 'conflict',
        bookingId: null,
        conflictId: c.id,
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
