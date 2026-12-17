import type { CustomerTrust } from '@/customers/customer-trust.service';
import { APPROVAL_DEADLINE_HOURS, type Booking } from './booking.entity';

/** Lo que ve el jugador de SU reserva. Nunca datos de otros jugadores. */
export function publicBookingView(b: Booking) {
  return {
    code: b.code,
    status: b.status,
    startsAt: b.startsAt.toISOString(),
    endsAt: b.endsAt.toISOString(),
    price: b.price,
    // El nombre que escribió quien reservó, NUNCA el guardado del cliente: con el teléfono de otro no se averigua su nombre.
    customerName: b.submittedName,
    cancelReason: b.cancelReason,
    /** Quién la canceló: el jugador ve "Cancelaste" solo si fue él (si no, el club o el sistema). */
    cancelledBy: b.cancelledBy,
    cancellableUntil: new Date(b.startsAt.getTime() - b.club.cancellationHours * 3600_000).toISOString(),
    /** Solo si está pendiente: si el club no la aprueba antes de esta hora, se cancela sola. */
    approvalExpiresAt:
      b.status === 'pending_approval'
        ? new Date(b.startsAt.getTime() - APPROVAL_DEADLINE_HOURS * 3600_000).toISOString()
        : null,
    /** Si el club la aprobó a mano (estaba pendiente): el jugador ve "El club confirmó tu turno". */
    approvedAt: b.approvedAt?.toISOString() ?? null,
    /** Pidió este horario todas las semanas: pendiente, aprobado (ya es turno fijo) o no aprobado. */
    recurringRequest: b.recurringRequest,
    // sportName: lo que ve el jugador cuando el club no deja elegir cancha ("Fútbol 5" en vez de "Cancha 2").
    court: { id: b.court.id, name: b.court.name, sportCode: b.court.sportCode, sportName: b.court.sport.name },
    club: {
      name: b.club.name,
      slug: b.club.slug,
      address: b.club.address,
      phone: b.club.phone,
      timezone: b.club.timezone,
      // Sin elección, el jugador ve el deporte y no la cancha: el club acomoda a cada uno donde quiere.
      playersChooseCourt: b.club.playersChooseCourt,
    },
  };
}

/**
 * Lo que ve el encargado en la agenda. `trust`: nivel ACTUAL de los clientes (faltazos, bloqueado…);
 * `customerTier` es la foto de cuando reservó (marca "Nuevo"). `userNames`: nombre de los encargados que la cambiaron o cancelaron.
 */
export function panelBookingView(b: Booking, trust: Map<string, CustomerTrust>, userNames: Map<string, string>) {
  const t = b.customerId ? trust.get(b.customerId) : undefined;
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
    /** Bloqueo cargado con "Bloquear varios": se puede quitar con todo su grupo. */
    blockGroupId: b.blockGroupId,
    recurringBookingId: b.recurringBookingId,
    /** Qué fecha del turno fijo es, y si el encargado la movió (null y false si no es de un turno fijo). */
    occurrenceDate: b.occurrenceDate,
    moved: b.recurringBookingId !== null && b.occurrenceMoved,
    /** Último cambio de día, hora o cancha desde el panel: cuándo y quién (null si se borró el usuario). */
    lastMove: b.movedAt
      ? { at: b.movedAt.toISOString(), byName: (b.movedByUserId && userNames.get(b.movedByUserId)) || null }
      : null,
    customerTier: b.customerTier,
    approvedAt: b.approvedAt?.toISOString() ?? null,
    /** Hora real en que empezaron a jugar (null si el encargado no marcó "Empezó"). */
    startedAt: b.startedAt?.toISOString() ?? null,
    endedAt: b.endedAt?.toISOString() ?? null,
    cancelReason: b.cancelReason,
    /** Quién la canceló y cuándo. `byName`: el encargado, si fue el club (null si no se guardó o se borró el usuario). */
    cancellation:
      b.cancelledAt && b.cancelledBy
        ? {
            at: b.cancelledAt.toISOString(),
            by: b.cancelledBy,
            byName: (b.cancelledByUserId && userNames.get(b.cancelledByUserId)) || null,
          }
        : null,
    /** El jugador pidió este horario todas las semanas (solo reservas web). */
    recurringRequest: b.recurringRequest,
    /** Nombre que escribió quien reservó por la web (null en manuales y turnos fijos). */
    submittedName: b.submittedName,
    /** Reservó con un nombre distinto al que el club tiene para ese teléfono: ¿es la misma persona? */
    nameMismatch:
      !!b.submittedName && !!b.customer && normalizeName(b.submittedName) !== normalizeName(b.customer.name),
    customer: b.customer
      ? {
          id: b.customer.id,
          name: b.customer.name,
          phone: b.customer.phoneE164,
          tier: t?.tier ?? null,
          strikes: t?.strikes ?? null,
        }
      : null,
  };
}

const normalizeName = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
