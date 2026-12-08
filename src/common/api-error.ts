import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Error de negocio con `code` estable (para la lógica de los clientes) y `message` en español (para mostrar).
 * `details`: datos que el cliente necesita para resolver el error (por ejemplo, el WhatsApp de un club suspendido).
 */
export class ApiError extends HttpException {
  constructor(status: HttpStatus, code: string, message: string, details?: Record<string, unknown>) {
    super({ statusCode: status, code, message, ...(details && { details }) }, status);
  }
}

/** Límite de intentos (throttler). */
export const TOO_MANY_REQUESTS_MESSAGE = 'Hiciste muchos intentos seguidos. Esperá un minuto y probá de nuevo.';

/** ¿Es un ApiError con alguno de estos códigos? */
export const isApiError = (e: unknown, ...codes: string[]): e is ApiError =>
  e instanceof ApiError && codes.includes((e.getResponse() as { code: string }).code);

export const notFound = (message = 'No encontramos lo que buscabas.') =>
  new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', message);

/** Errores de Postgres que el dominio usa a propósito. */
export const PG = {
  EXCLUSION_VIOLATION: '23P01',
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
} as const;

export function isPgError(e: unknown, code: string): boolean {
  return typeof e === 'object' && e !== null && 'code' in e && e.code === code;
}
