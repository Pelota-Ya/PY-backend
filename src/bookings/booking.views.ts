import type { Booking } from './booking.entity';

/** Lo que ve el jugador de SU reserva. Nunca datos de otros jugadores. */
export function publicBookingView(b: Booking) {
  return {
    code: b.code,
    status: b.status,
    startsAt: b.startsAt.toISOString(),
    endsAt: b.endsAt.toISOString(),
    price: b.price,
    customerName: b.customer?.name ?? null,
    cancellableUntil: new Date(b.startsAt.getTime() - b.club.cancellationHours * 3600_000).toISOString(),
    court: { id: b.court.id, name: b.court.name, sportCode: b.court.sportCode },
    club: {
      name: b.club.name,
      slug: b.club.slug,
      address: b.club.address,
      phone: b.club.phone,
      timezone: b.club.timezone,
    },
  };
}

/** Lo que ve el encargado en la agenda. */
export function panelBookingView(b: Booking) {
  return {
    id: b.id,
    courtId: b.courtId,
    startsAt: b.startsAt.toISOString(),
    endsAt: b.endsAt.toISOString(),
    status: b.status,
    kind: b.kind,
    source: b.source,
    code: b.code,
    price: b.price,
    blockReason: b.blockReason,
    recurringBookingId: b.recurringBookingId,
    customer: b.customer ? { name: b.customer.name, phone: b.customer.phoneE164 } : null,
  };
}
