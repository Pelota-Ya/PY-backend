import sharp from 'sharp';
import { isApiError } from '@/common/api-error';
import { decodedBytes, looksLikeAcceptedImage, MAX_DECODED_BYTES, MAX_WAITING, processImage } from '../image-processor';

/** Una foto "de celular": JPEG apaisado guardado de costado (EXIF orientation 6, como sacan los teléfonos) y con GPS. */
const phonePhoto = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#3a7d44' } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .withExif({ IFD0: { Make: 'Telefono', Model: 'X' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '38/1 43/1 0/1' } })
    .toBuffer();

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .png()
    .toBuffer();

const rejects = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  return isApiError(e, 'INVALID_IMAGE');
};

describe('processImage', () => {
  it('una foto del complejo queda en WebP de 1600 de lado mayor, derecha y sin EXIF (sin GPS)', async () => {
    const input = await phonePhoto(4000, 3000);
    const inputMeta = await sharp(input).metadata();
    expect([inputMeta.orientation, inputMeta.exif?.includes('Telefono')]).toEqual([6, true]);
    const out = await processImage(input, 'photo');
    const meta = await sharp(out.buffer).metadata();
    expect({
      format: meta.format,
      w: out.width,
      h: out.height,
      exif: meta.exif,
      orientation: meta.orientation,
    }).toEqual({
      format: 'webp',
      w: 1200,
      h: 1600,
      exif: undefined,
      orientation: undefined,
    });
  });

  it('el banner llega hasta 1920 de ancho', async () => {
    const out = await processImage(await png(3840, 1280), 'banner');
    expect([out.width, out.height]).toEqual([1920, 640]);
  });

  it('el logo llega hasta 512 y conserva la transparencia', async () => {
    const out = await processImage(await png(2000, 1000), 'logo');
    const meta = await sharp(out.buffer).metadata();
    expect([out.width, out.height, meta.hasAlpha]).toEqual([512, 256, true]);
  });

  it('no agranda una imagen chica', async () => {
    const out = await processImage(await png(300, 200), 'photo');
    expect([out.width, out.height]).toEqual([300, 200]);
  });

  it('rechaza un archivo que no es una imagen aunque se llame .jpg', async () => {
    expect(await rejects(processImage(Buffer.from('%PDF-1.7 esto no es una foto'), 'photo'))).toBe(true);
  });

  it('rechaza formatos que no aceptamos (GIF)', async () => {
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } })
      .gif()
      .toBuffer();
    expect(await rejects(processImage(gif, 'photo'))).toBe(true);
  });

  it('rechaza una imagen cortada a la mitad', async () => {
    const jpg = await phonePhoto(800, 600);
    expect(await rejects(processImage(jpg.subarray(0, jpg.length / 2), 'photo'))).toBe(true);
  });
});

describe('processImage: topes de memoria (la API corre con 512 MB)', () => {
  const codeOf = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (e: unknown) =>
        isApiError(e, 'IMAGE_TOO_LARGE', 'IMAGES_BUSY', 'INVALID_IMAGE')
          ? (e.getResponse() as { code: string }).code
          : e,
    );

  it('procesa de a una: con la fila llena, la que sobra da IMAGES_BUSY en vez de juntar memoria', async () => {
    const img = await png(400, 300);
    const all = await Promise.all(Array.from({ length: MAX_WAITING + 3 }, () => codeOf(processImage(img, 'photo'))));
    expect(all).toEqual([...Array<string>(MAX_WAITING + 1).fill('ok'), 'IMAGES_BUSY', 'IMAGES_BUSY']);
    // Terminadas todas, la fila queda libre otra vez.
    expect(await codeOf(processImage(img, 'photo'))).toBe('ok');
  });

  it('un PNG de más de 40 MP da IMAGE_TOO_LARGE sin llegar a descomprimirse', async () => {
    const huge = await sharp({ create: { width: 7000, height: 6000, channels: 3, background: '#fff' } })
      .png({ compressionLevel: 1 })
      .toBuffer();
    expect(await codeOf(processImage(huge, 'photo'))).toBe('IMAGE_TOO_LARGE');
  });

  it('cuenta los bytes por canal: un PNG de 16 bits con transparencia de 25 MP se pasa del tope', () => {
    const meta = { width: 5000, height: 5000, channels: 4 as const, depth: 'ushort' as const };
    expect(decodedBytes(meta)).toBeGreaterThan(MAX_DECODED_BYTES);
    expect(decodedBytes({ ...meta, depth: 'uchar' })).toBeLessThan(MAX_DECODED_BYTES);
  });

  it('mira el principio del archivo antes de dárselo a sharp: un SVG o un PDF no pasan', async () => {
    expect(looksLikeAcceptedImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe(false);
    expect(looksLikeAcceptedImage(Buffer.from('%PDF-1.7'))).toBe(false);
    expect(looksLikeAcceptedImage(await png(10, 10))).toBe(true);
    expect(
      looksLikeAcceptedImage(
        await sharp(await png(10, 10))
          .webp()
          .toBuffer(),
      ),
    ).toBe(true);
    expect(looksLikeAcceptedImage(await phonePhoto(10, 10))).toBe(true);
  });
});
