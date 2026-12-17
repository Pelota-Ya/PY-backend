import { HttpStatus } from '@nestjs/common';
import { In, type DataSource, type EntityManager } from 'typeorm';
import { ApiError, isPgError, PG } from '@/common/api-error';
import { generateBookingCode } from '@/common/tokens';
import { ACTIVE_STATUSES, Booking } from './booking.entity';

export const slotTaken = () =>
  new ApiError(HttpStatus.CONFLICT, 'SLOT_TAKEN', 'Ese horario se acaba de ocupar. Elegí otro.');

/**
 * Inserta una reserva. La garantía contra solapamientos es la constraint de Postgres (23P01),
 * no un SELECT previo: dos requests simultáneos → uno gana, el otro recibe SLOT_TAKEN.
 *
 * - Cada intento corre en su propia transacción (tras un error, una transacción de Postgres queda abortada).
 * - `guard` corre dentro de la misma transacción antes del INSERT (ej.: tope por teléfono con lock). Lo que devuelva
 *   se suma a los datos de la reserva (ej.: status pendiente según el nivel de confianza del cliente).
 * - Reintenta solo si choca el código corto (muy improbable).
 */
export async function insertBooking(
  ds: DataSource,
  data: Partial<Booking>,
  clubName: string,
  guard?: (em: EntityManager) => Promise<Partial<Booking> | void>,
): Promise<Booking> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = data.kind === 'block' ? null : generateBookingCode(clubName);
    try {
      return await ds.transaction(async (em) => {
        const extra = guard ? await guard(em) : undefined;
        const repo = em.getRepository(Booking);
        return repo.save(repo.create({ ...data, ...extra, code }));
      });
    } catch (e) {
      if (isPgError(e, PG.EXCLUSION_VIOLATION)) throw slotTaken();
      // La cancha se borró mientras se reservaba. SLOT_NOT_OFFERED: con asignación automática prueba la siguiente.
      if (isPgError(e, PG.FOREIGN_KEY_VIOLATION))
        throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'SLOT_NOT_OFFERED', 'Esa cancha ya no está. Elegí otra.');
      if (isPgError(e, PG.UNIQUE_VIOLATION) && (e as { constraint?: string }).constraint === 'bookings_club_code_uq')
        continue;
      throw e;
    }
  }
  throw new Error('No se pudo generar un código de reserva único');
}

/** Cancela solo si sigue activa: confirmada o pendiente (dos cancelaciones simultáneas: la segunda no pisa a la primera). */
export async function cancelIfActive(
  ds: DataSource,
  id: string,
  by: 'customer' | 'club' | 'system',
  now: Date,
  userId: string | null = null,
): Promise<void> {
  const r = await ds
    .getRepository(Booking)
    .update(
      { id, status: In(ACTIVE_STATUSES) },
      { status: 'cancelled', cancelledAt: now, cancelledBy: by, cancelledByUserId: userId },
    );
  if (r.affected !== 1) throw new ApiError(HttpStatus.CONFLICT, 'NOT_ACTIVE', 'Esta reserva ya no está activa.');
}
