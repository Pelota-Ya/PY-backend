import { HttpStatus } from '@nestjs/common';
import { ApiError, notFound } from '@/common/api-error';
import { type Clash, clashMessage } from './core/clashes';

/** En la respuesta del choque: el mensaje nombra el primero y cuenta todos. */
const MAX_CLASH_DETAILS = 20;

/** Errores que comparten el alta, la edición y la aprobación de pedidos de turnos fijos. */
export const ruleNotFound = () => notFound('No encontramos ese turno fijo.');

export const notActive = () => new ApiError(HttpStatus.CONFLICT, 'NOT_ACTIVE', 'Este turno fijo ya está dado de baja.');

export const courtInactive = () =>
  new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'COURT_INACTIVE', 'Esa cancha está desactivada.');

export const badDuration = () =>
  new ApiError(HttpStatus.BAD_REQUEST, 'BAD_RANGE', 'La duración tiene que ser de 15 minutos o múltiplos.');

export const clashError = (clashes: Clash[], tz: string) =>
  new ApiError(HttpStatus.CONFLICT, 'RECURRING_CLASH', clashMessage(clashes, tz), {
    clashes: clashes.slice(0, MAX_CLASH_DETAILS),
    total: clashes.length,
  });
