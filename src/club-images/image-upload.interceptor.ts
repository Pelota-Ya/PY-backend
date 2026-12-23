import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  type NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Observable } from 'rxjs';
import { ApiError } from '@/common/api-error';

/** Tope de la foto que manda el celular, antes de achicarla. */
export const MAX_UPLOAD_MB = 10;

const Multer = FileInterceptor('file', {
  storage: memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 0, parts: 2 },
});

/**
 * Recibe una sola imagen en el campo `file` (multipart), en memoria y con tope de tamaño. Corre después de los
 * guards: un usuario sin permiso no llega a mandar el archivo. Traduce los errores de multer al formato de la API.
 */
@Injectable()
export class ImageUploadInterceptor implements NestInterceptor {
  private readonly multer = new Multer();

  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    try {
      return await this.multer.intercept(ctx, next);
    } catch (e) {
      if (e instanceof PayloadTooLargeException) {
        throw new ApiError(
          HttpStatus.PAYLOAD_TOO_LARGE,
          'IMAGE_TOO_LARGE',
          `La foto pesa más de ${MAX_UPLOAD_MB} MB. Probá con otra o sacala de nuevo con menos calidad.`,
        );
      }
      if (e instanceof BadRequestException) {
        // Nest deja el mensaje de multer ("Too many files", "Unexpected field", "Unexpected end of form"…).
        const message = /too many files/i.test(e.message)
          ? 'Mandá una sola foto por vez.'
          : 'No pudimos recibir la foto. Probá de nuevo.';
        throw new ApiError(HttpStatus.BAD_REQUEST, 'INVALID_UPLOAD', message);
      }
      throw e;
    }
  }
}
