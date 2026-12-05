import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';

const DEFAULT_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'UNPROCESSABLE',
  429: 'TOO_MANY_REQUESTS',
};

/**
 * Los errores de un objeto anidado llegan con la ruta adelante ("owner.Ingresá el nombre…", "schedule.1.Elegí…"):
 * se saca, el mensaje ya dice de qué campo habla. Y se juntan sin doble punto.
 */
export function joinMessages(messages: unknown[]): string {
  return messages
    .map((m) =>
      String(m)
        .replace(/^(?:[a-zA-Z]\w*\.|\d+\.)+(?=[^\s.])/, '')
        .replace(/\.$/, ''),
    )
    .join('. ')
    .concat('.');
}

/** Toda respuesta de error tiene la forma { statusCode, code, message, details? } (contrato de la API). */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const obj = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
      const rawMessage = obj.message ?? exception.message;
      // Un message que no es texto ni lista (objeto) se mostraría como "[object Object]": se usa el del error.
      const message = Array.isArray(rawMessage)
        ? joinMessages(rawMessage)
        : typeof rawMessage === 'string'
          ? rawMessage
          : exception.message;
      res.status(status).json({
        statusCode: status,
        code: typeof obj.code === 'string' ? obj.code : (DEFAULT_CODES[status] ?? 'ERROR'),
        message,
        ...(typeof obj.details === 'object' && obj.details !== null && { details: obj.details }),
      });
      return;
    }
    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: 500,
      code: 'INTERNAL',
      message: 'Algo salió mal de nuestro lado. Probá de nuevo en un rato.',
    });
  }
}
