import { HttpStatus } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import { ApiError, isPgError, PG } from '@/common/api-error';
import { generateBookingCode } from '@/common/tokens';
import { Booking } from './booking.entity';

export const slotTaken = () =>
  new ApiError(HttpStatus.CONFLICT, 'SLOT_TAKEN', 'Ese horario se acaba de ocupar. Elegí otro.');

/**
 * Inserta una reserva. La garantía contra solapamientos es la constraint de Postgres (23P01),
 * no un SELECT previo: dos requests simultáneos → uno gana, el otro recibe SLOT_TAKEN.
 *
 * - Cada intento corre en su propia transacción (tras un error, una transacción de Postgres queda abortada).
 * - `guard` corre dentro de la misma transacción antes del INSERT (ej.: tope por teléfono con lock).
 * - Reintenta solo si choca el código corto (muy improbable).
 */
export async function insertBooking(
  ds: DataSource,
  data: Partial<Booking>,
  clubName: string,
  guard?: (em: EntityManager) => Promise<void>,
): Promise<Booking> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = data.kind === 'block' ? null : generateBookingCode(clubName);
    try {
      return await ds.transaction(async (em) => {
        if (guard) await guard(em);
        const repo = em.getRepository(Booking);
        return repo.save(repo.create({ ...data, code }));
      });
    } catch (e) {
      if (isPgError(e, PG.EXCLUSION_VIOLATION)) throw slotTaken();
      if (isPgError(e, PG.UNIQUE_VIOLATION) && (e as { constraint?: string }).constraint === 'bookings_club_code_uq')
        continue;
      throw e;
    }
  }
  throw new Error('No se pudo generar un código de reserva único');
}

/** Cancela solo si sigue confirmada (dos cancelaciones simultáneas: la segunda no pisa a la primera). */
export async function cancelIfConfirmed(
  ds: DataSource,
  id: string,
  by: 'customer' | 'club' | 'system',
  now: Date,
): Promise<void> {
  const r = await ds
    .getRepository(Booking)
    .update({ id, status: 'confirmed' }, { status: 'cancelled', cancelledAt: now, cancelledBy: by });
  if (r.affected !== 1) throw new ApiError(HttpStatus.CONFLICT, 'NOT_ACTIVE', 'Esta reserva ya no está activa.');
}
