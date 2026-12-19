import { HttpStatus } from '@nestjs/common';
import { instantToLocalDate, instantToLocalMinute } from '@/availability/core/local-time';
import { ApiError } from '@/common/api-error';
import { normalizeArPhone } from '@/common/phone';
import type { Booking } from './booking.entity';

type Saved = Pick<Booking, 'kind' | 'courtId' | 'startsAt' | 'endsAt' | 'status' | 'price' | 'blockReason'> & {
  customer?: { name: string; phoneE164: string } | null;
};

export interface ReplayInput {
  kind: 'booking' | 'block';
  courtId: string;
  startsAt: Date;
  endsAt: Date;
  customerName?: string;
  customerPhone?: string;
  price?: number;
  blockReason?: string;
}

/**
 * Qué es un alta que llega con una clave que ya se usó:
 * - `same`: el mismo pedido otra vez (se cortó la respuesta) → se devuelve la reserva que ya existe.
 * - `moved`: otra cancha, horario o tipo (el encargado creyó que no se había guardado y lo cambió).
 * - `changed`: mismo lugar pero otro cliente, celular, precio o motivo (corrigió un dato después del corte).
 * - `cancelled`: se guardó y después alguien la canceló.
 */
export type ReplayKind = 'same' | 'moved' | 'changed' | 'cancelled';

export function classifyReplay(saved: Saved, input: ReplayInput): ReplayKind {
  if (saved.status === 'cancelled') return 'cancelled';
  const samePlace =
    saved.kind === input.kind &&
    saved.courtId === input.courtId &&
    saved.startsAt.getTime() === input.startsAt.getTime() &&
    saved.endsAt.getTime() === input.endsAt.getTime();
  if (!samePlace) return 'moved';
  const sameData =
    input.kind === 'block'
      ? (input.blockReason ?? null) === saved.blockReason
      : saved.customer?.name === input.customerName?.trim() &&
        saved.customer?.phoneE164 === normalizeArPhone(input.customerPhone ?? '') &&
        (input.price === undefined || input.price === saved.price);
  return sameData ? 'same' : 'changed';
}

const hhmm = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** No se crea otra reserva: se le dice al encargado dónde quedó la primera y por qué no se guardó lo nuevo. */
export function replayError(kind: Exclude<ReplayKind, 'same'>, saved: Saved, courtName: string, tz: string): ApiError {
  const [, month, day] = instantToLocalDate(saved.startsAt, tz).split('-');
  const where = `en ${courtName}, el ${day}/${month} a las ${hhmm(instantToLocalMinute(saved.startsAt, tz))}`;
  const what = saved.kind === 'block' ? 'Este bloqueo' : 'Este turno';
  if (kind === 'cancelled')
    return new ApiError(
      HttpStatus.CONFLICT,
      'SAVED_THEN_CANCELLED',
      `${what} se había guardado ${where}, pero después lo cancelaron. Si lo querés, guardalo de nuevo.`,
    );
  const data = kind === 'changed' ? ' con otros datos' : '';
  return new ApiError(
    HttpStatus.CONFLICT,
    'ALREADY_SAVED',
    `${what} ya se había guardado ${where}${data}. Revisalo en la agenda.`,
  );
}
