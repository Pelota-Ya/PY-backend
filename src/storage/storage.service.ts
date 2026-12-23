import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ApiError } from '@/common/api-error';
import { env, type Env } from '@/config/env';

type StorageConfig = {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl: string;
};

/** La configuración de las variables STORAGE_*, o null si no hay almacenamiento (local sin las variables). */
export function storageConfigOf(e: Env): StorageConfig | null {
  if (!e.STORAGE_BUCKET || !e.STORAGE_ACCESS_KEY_ID || !e.STORAGE_SECRET_ACCESS_KEY || !e.STORAGE_PUBLIC_URL) {
    return null;
  }
  return {
    endpoint: e.STORAGE_ENDPOINT,
    region: e.STORAGE_REGION,
    bucket: e.STORAGE_BUCKET,
    accessKeyId: e.STORAGE_ACCESS_KEY_ID,
    secretAccessKey: e.STORAGE_SECRET_ACCESS_KEY,
    publicUrl: e.STORAGE_PUBLIC_URL,
  };
}

/**
 * Archivos públicos (fotos de los clubes) en un almacenamiento que hable S3: SeaweedFS en local, Supabase Storage o
 * AWS S3. Es lo único de la API que conoce S3: cambiar de proveedor es cambiar las variables STORAGE_*.
 * Cada archivo se sube con un nombre nuevo: se cachea una semana (no un año, para que una foto borrada deje de verse).
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly config = storageConfigOf(env());
  private readonly client =
    this.config &&
    new S3Client({
      endpoint: this.config.endpoint,
      region: this.config.region,
      // Supabase y SeaweedFS usan <endpoint>/<bucket>/<clave>; AWS, <bucket>.s3.<región>.amazonaws.com.
      forcePathStyle: Boolean(this.config.endpoint),
      credentials: { accessKeyId: this.config.accessKeyId, secretAccessKey: this.config.secretAccessKey },
      // El SDK manda checksums CRC32 en cada subida por defecto; no todos los compatibles con S3 los aceptan.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      // Si el almacenamiento se cuelga, que el pedido termine (y suelte la foto en memoria) en vez de esperar.
      requestHandler: { connectionTimeout: 5_000, requestTimeout: 20_000 },
    });

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    if (!this.client || !this.config) {
      throw new ApiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'STORAGE_UNAVAILABLE',
        'Por ahora no se pueden subir fotos. Probá de nuevo más tarde.',
      );
    }
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: 'public, max-age=604800, immutable',
        }),
      );
    } catch (e) {
      this.logger.error(`No se pudo subir ${key}: ${e instanceof Error ? e.message : String(e)}`);
      throw new ApiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'STORAGE_UNAVAILABLE',
        'No pudimos guardar la foto. Probá de nuevo en un rato.',
      );
    }
  }

  /** Borra sin fallar: un archivo que quedó suelto no rompe nada, una foto que no se puede cambiar sí. */
  async removeQuietly(key: string): Promise<void> {
    if (!this.client || !this.config) return;
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
    } catch (e) {
      this.logger.warn(`No se pudo borrar ${key}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** URL pública de un archivo. Null si no hay almacenamiento configurado (la foto no se puede mostrar). */
  publicUrl(key: string): string | null {
    return this.config ? `${this.config.publicUrl}/${key}` : null;
  }
}
