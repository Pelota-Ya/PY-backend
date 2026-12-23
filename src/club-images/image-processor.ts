import { HttpStatus } from '@nestjs/common';
import sharp, { type Metadata } from 'sharp';
import { ApiError } from '@/common/api-error';

// Cada imagen usa un solo hilo y sin caché de libvips. Que vayan de a una lo asegura `oneAtATime`, no esto.
sharp.concurrency(1);
sharp.cache(false);

export type ImageKind = 'logo' | 'banner' | 'photo';

/** Lado máximo de cada tipo. El front recorta al mostrar (object-cover): acá solo se achica. */
const MAX_SIZE: Record<ImageKind, { width: number; height: number }> = {
  logo: { width: 512, height: 512 },
  banner: { width: 1920, height: 1920 },
  photo: { width: 1600, height: 1600 },
};

/**
 * Tope de píxeles de entrada. El JPEG se achica mientras se lee (una foto de 50 MP usa ~20 MB), así que entran las
 * cámaras de 50 y 108 MP. PNG y WebP se descomprimen enteros: ahí el tope es menor y además se mira la memoria.
 */
export const MAX_INPUT_PIXELS = { jpeg: 110_000_000, other: 40_000_000 };

/**
 * Tope de memoria de un PNG o WebP descomprimido. Los píxeles solos no alcanzan: un PNG de 16 bits con transparencia
 * ocupa 8 bytes por píxel. 150 MB deja pasar cualquier captura o logo real.
 */
export const MAX_DECODED_BYTES = 150 * 1024 * 1024;

/** Imágenes que pueden esperar mientras se procesa otra. La API tiene 512 MB (Render gratis). */
export const MAX_WAITING = 3;

const BYTES_PER_SAMPLE: Record<string, number> = {
  uchar: 1,
  char: 1,
  ushort: 2,
  short: 2,
  uint: 4,
  int: 4,
  float: 4,
  complex: 8,
  double: 8,
  dpcomplex: 16,
};

export type ProcessedImage = { buffer: Buffer; width: number; height: number };

const invalidImage = () =>
  new ApiError(
    HttpStatus.BAD_REQUEST,
    'INVALID_IMAGE',
    'No pudimos leer esa imagen. Probá con una foto en JPG, PNG o WebP.',
  );

const tooBig = () =>
  new ApiError(
    HttpStatus.PAYLOAD_TOO_LARGE,
    'IMAGE_TOO_LARGE',
    'La foto es demasiado grande. Probá con otra o sacala de nuevo con menos calidad.',
  );

/** Memoria que ocupa la imagen descomprimida, según lo que dice su encabezado. */
export function decodedBytes(meta: Pick<Metadata, 'width' | 'height' | 'channels' | 'depth'>): number {
  return (meta.width ?? 0) * (meta.height ?? 0) * (meta.channels ?? 4) * (BYTES_PER_SAMPLE[meta.depth ?? ''] ?? 8);
}

/**
 * ¿Es JPEG, PNG o WebP? Se mira el principio del archivo antes de dárselo a sharp: así ningún otro lector de libvips
 * (SVG, PDF, TIFF…) llega a abrir lo que mandaron.
 */
export function looksLikeAcceptedImage(b: Buffer): boolean {
  const jpeg = b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const png = b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const webp = b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP';
  return jpeg || png || webp;
}

let busy = false;
const waiting: (() => void)[] = [];

/** Corre de a una imagen por vez en todo el proceso. Con la fila llena, rechaza en vez de juntar memoria. */
async function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  if (busy) {
    if (waiting.length >= MAX_WAITING) {
      throw new ApiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'IMAGES_BUSY',
        'Estamos procesando otras fotos. Probá de nuevo en unos segundos.',
      );
    }
    // La que termina le pasa el turno directo (busy sigue en true).
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  busy = true;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else busy = false;
  }
}

/**
 * Valida que el archivo sea de verdad una imagen JPEG, PNG o WebP (mirando el contenido, no el nombre), la endereza
 * según el EXIF del celular, la achica y la pasa a WebP sin metadatos: así no viaja el GPS de quien sacó la foto.
 */
export async function processImage(input: Buffer, kind: ImageKind): Promise<ProcessedImage> {
  if (!looksLikeAcceptedImage(input)) throw invalidImage();
  return oneAtATime(async () => {
    try {
      // metadata() lee solo el encabezado: los topes se miran antes de descomprimir nada.
      const meta = await sharp(input, { limitInputPixels: false }).metadata();
      if (!meta.format || !['jpeg', 'png', 'webp'].includes(meta.format)) throw invalidImage();
      const isJpeg = meta.format === 'jpeg';
      const pixelLimit = isJpeg ? MAX_INPUT_PIXELS.jpeg : MAX_INPUT_PIXELS.other;
      if ((meta.width ?? 0) * (meta.height ?? 0) > pixelLimit) throw tooBig();
      if (!isJpeg && decodedBytes(meta) > MAX_DECODED_BYTES) throw tooBig();
      const { data, info } = await sharp(input, { limitInputPixels: pixelLimit, failOn: 'truncated' })
        .rotate()
        .resize({ ...MAX_SIZE[kind], fit: 'inside', withoutEnlargement: true })
        .webp({ quality: kind === 'logo' ? 90 : 80 })
        .toBuffer({ resolveWithObject: true });
      return { buffer: data, width: info.width, height: info.height };
    } catch (e) {
      if (e instanceof ApiError) throw e;
      // sharp no la pudo leer: archivo roto o cortado.
      throw invalidImage();
    }
  });
}
