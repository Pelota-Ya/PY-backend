import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { StorageService } from '@/storage/storage.service';
import { ClubImage } from './club-image.entity';
import { processImage, type ProcessedImage } from './image-processor';

/** Fotos del complejo por club (además del logo y el banner). */
export const MAX_PHOTOS = 8;

export type SingleImageKind = 'logo' | 'banner';
type ImageView = { url: string; width: number; height: number };
export type ClubImagesView = {
  logo: ImageView | null;
  banner: ImageView | null;
  photos: (ImageView & { id: string })[];
};

const photoLimit = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'PHOTO_LIMIT',
    `Ya cargaste ${MAX_PHOTOS} fotos, que es el máximo. Borrá una para subir otra.`,
  );

/**
 * Logo, banner y fotos del complejo. Orden de cada cambio: procesar → subir el archivo nuevo → guardar en la base →
 * borrar el viejo. Si falla la base, se borra el nuevo; si falla un borrado, queda un archivo suelto y nada se rompe.
 * Los cambios de un club van de a uno (lock del club): dos subidas juntas no pasan el tope ni dejan dos logos.
 */
@Injectable()
export class ClubImagesService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly storage: StorageService,
  ) {}

  async view(clubId: string): Promise<ClubImagesView> {
    const images = await this.ds.getRepository(ClubImage).find({
      where: { clubId },
      order: { position: 'ASC', createdAt: 'ASC' },
    });
    return this.viewOf(images);
  }

  viewOf(images: ClubImage[]): ClubImagesView {
    const views = images.flatMap((i) => {
      const url = this.storage.publicUrl(i.storageKey);
      return url ? [{ id: i.id, kind: i.kind, url, width: i.width, height: i.height }] : [];
    });
    const single = (kind: SingleImageKind) => {
      const v = views.find((i) => i.kind === kind);
      return v ? { url: v.url, width: v.width, height: v.height } : null;
    };
    return {
      logo: single('logo'),
      banner: single('banner'),
      photos: views.filter((i) => i.kind === 'photo').map(({ id, url, width, height }) => ({ id, url, width, height })),
    };
  }

  /** Pone o cambia el logo o el banner. */
  async setSingle(clubId: string, kind: SingleImageKind, file: Buffer): Promise<ClubImagesView> {
    const old = await this.store(clubId, await processImage(file, kind), async (em, row) => {
      const repo = em.getRepository(ClubImage);
      const previous = await repo.findOneBy({ clubId, kind });
      if (previous) await repo.delete({ id: previous.id });
      await repo.insert({ ...row, kind, position: 0 });
      return previous?.storageKey ?? null;
    });
    if (old) await this.storage.removeQuietly(old);
    return this.view(clubId);
  }

  async removeSingle(clubId: string, kind: SingleImageKind): Promise<ClubImagesView> {
    const removed = await this.ds.transaction(async (em) => {
      await lockClub(em, clubId);
      const image = await em.getRepository(ClubImage).findOneBy({ clubId, kind });
      if (image) await em.getRepository(ClubImage).delete({ id: image.id });
      return image;
    });
    if (removed) await this.storage.removeQuietly(removed.storageKey);
    return this.view(clubId);
  }

  /** Suma una foto del complejo al final. */
  async addPhoto(clubId: string, file: Buffer): Promise<ClubImagesView> {
    // Antes de procesar: si ya está lleno, no gasta memoria ni sube nada. Se vuelve a mirar adentro del lock.
    if ((await this.ds.getRepository(ClubImage).countBy({ clubId, kind: 'photo' })) >= MAX_PHOTOS) throw photoLimit();
    await this.store(clubId, await processImage(file, 'photo'), async (em, row) => {
      const photos = await em
        .getRepository(ClubImage)
        .find({ where: { clubId, kind: 'photo' }, select: { position: true } });
      if (photos.length >= MAX_PHOTOS) throw photoLimit();
      const position = photos.reduce((max, p) => Math.max(max, p.position + 1), 0);
      await em.getRepository(ClubImage).insert({ ...row, kind: 'photo', position });
    });
    return this.view(clubId);
  }

  async removePhoto(clubId: string, photoId: string): Promise<ClubImagesView> {
    const removed = await this.ds.transaction(async (em) => {
      await lockClub(em, clubId);
      const photo = await em.getRepository(ClubImage).findOneBy({ id: photoId, clubId, kind: 'photo' });
      if (!photo) throw notFound('No encontramos esa foto. Actualizá la página.');
      await em.getRepository(ClubImage).delete({ id: photo.id });
      return photo;
    });
    await this.storage.removeQuietly(removed.storageKey);
    return this.view(clubId);
  }

  /** Nuevo orden de las fotos del complejo: tienen que venir todas, sin repetir (si no, alguien cambió algo en el medio). */
  async reorderPhotos(clubId: string, ids: string[]): Promise<ClubImagesView> {
    await this.ds.transaction(async (em) => {
      await lockClub(em, clubId);
      const repo = em.getRepository(ClubImage);
      const photos = await repo.find({ where: { clubId, kind: 'photo' }, select: { id: true } });
      const current = new Set(photos.map((p) => p.id));
      if (new Set(ids).size !== ids.length || ids.length !== current.size || ids.some((id) => !current.has(id))) {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'PHOTO_ORDER_MISMATCH',
          'Las fotos cambiaron mientras las ordenabas. Actualizá la página y probá de nuevo.',
        );
      }
      for (const [position, id] of ids.entries()) await repo.update({ id, clubId }, { position });
    });
    return this.view(clubId);
  }

  /**
   * Sube el archivo y corre `save` en una transacción con el club trabado. Si `save` falla, borra el archivo recién
   * subido. Devuelve lo que devuelve `save` (por ejemplo, la clave del archivo que reemplazó).
   */
  private async store<T>(
    clubId: string,
    image: ProcessedImage,
    save: (em: EntityManager, row: Pick<ClubImage, 'clubId' | 'storageKey' | 'width' | 'height'>) => Promise<T>,
  ): Promise<T> {
    // Sin el id del club: la URL es pública y no tiene por qué mostrarlo. El club queda en la base.
    const storageKey = `img/${randomUUID()}.webp`;
    await this.storage.put(storageKey, image.buffer, 'image/webp');
    try {
      return await this.ds.transaction(async (em) => {
        await lockClub(em, clubId);
        return save(em, { clubId, storageKey, width: image.width, height: image.height });
      });
    } catch (e) {
      await this.storage.removeQuietly(storageKey);
      throw e;
    }
  }
}

/**
 * Traba el club mientras se cambian sus imágenes. `for_no_key_update` y no `FOR UPDATE`: no choca con las reservas
 * que entran a la vez (sus FK al club solo piden `FOR KEY SHARE`).
 */
async function lockClub(em: EntityManager, clubId: string) {
  const club = await em.findOne(Club, {
    where: { id: clubId },
    select: { id: true },
    lock: { mode: 'for_no_key_update' },
  });
  if (!club) throw notFound();
}
