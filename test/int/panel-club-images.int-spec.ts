/**
 * Logo, banner y fotos del club por HTTP, contra Postgres real y un almacenamiento falso en memoria: solo el dueño
 * cambia, el tope de 8 fotos aguanta subidas simultáneas, reemplazar borra el archivo viejo y la web del jugador
 * recibe las URLs.
 */
import 'dotenv/config';
import { HttpStatus, type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import sharp from 'sharp';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { ClubImage } from '@/club-images/club-image.entity';
import { MAX_PHOTOS } from '@/club-images/club-images.service';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiError } from '@/common/api-error';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { StorageService } from '@/storage/storage.service';
import { User } from '@/users/user.entity';

const PASSWORD = 'una-clave-de-prueba';
const PUBLIC_URL = 'https://fotos.test';
const mail = (who: string) => `${who}@test-club-images.test`;
const WHO = ['owner', 'staff', 'intruso'] as const;
const SLUGS = ['test-club-images', 'test-club-images-otro'];

/** Almacenamiento en memoria con la misma interfaz que StorageService. */
class FakeStorage {
  files = new Map<string, Buffer>();
  failNextPut = false;
  put(key: string, body: Buffer): Promise<void> {
    if (this.failNextPut) {
      this.failNextPut = false;
      // Lo mismo que hace StorageService cuando S3 no responde.
      return Promise.reject(
        new ApiError(HttpStatus.SERVICE_UNAVAILABLE, 'STORAGE_UNAVAILABLE', 'No pudimos guardar la foto.'),
      );
    }
    this.files.set(key, body);
    return Promise.resolve();
  }
  removeQuietly(key: string): Promise<void> {
    this.files.delete(key);
    return Promise.resolve();
  }
  publicUrl(key: string) {
    return `${PUBLIC_URL}/${key}`;
  }
  /** Lo guardado: en cada test sube un solo club (el intruso nunca llega a subir). */
  keys() {
    return [...this.files.keys()];
  }
}

const jpeg = (width = 1200, height = 800) =>
  sharp({ create: { width, height, channels: 3, background: '#3a7d44' } })
    .jpeg()
    .toBuffer();

describe('Panel: fotos del club', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  let photo: Buffer;
  const storage = new FakeStorage();
  const cookies: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const base = (c: Club = club) => `/clubs/${c.id}/images`;
  const upload = (who: string, method: 'put' | 'post', path: string, file: Buffer = photo, name = 'foto.jpg') =>
    http()[method](path).set('Cookie', cookies[who]).attach('file', file, name);
  const as = (who: string) => ({
    get: (path: string) => http().get(path).set('Cookie', cookies[who]),
    put: (path: string, body: object) => http().put(path).set('Cookie', cookies[who]).send(body),
    delete: (path: string) => http().delete(path).set('Cookie', cookies[who]),
  });
  const rows = (kind?: ClubImage['kind']) =>
    ds.getRepository(ClubImage).find({ where: { clubId: club.id, ...(kind && { kind }) } });

  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: In(WHO.map(mail)) });
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      // El límite de subidas por minuto no es lo que se prueba acá, y todo sale de la misma IP.
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: () => ({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 }) })
      .overrideProvider(StorageService)
      .useValue(storage)
      .compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    await clean();
    photo = await jpeg();

    const clubs = ds.getRepository(Club);
    club = await clubs.save({ name: 'Club Fotos', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const who of WHO) {
      const user = await ds.getRepository(User).save({ email: mail(who), name: who, passwordHash });
      await ds.getRepository(ClubMember).save({
        clubId: who === 'intruso' ? other.id : club.id,
        userId: user.id,
        role: who === 'staff' ? 'staff' : 'owner',
      });
      const r = await http()
        .post('/auth/login')
        .send({ email: mail(who), password: PASSWORD });
      cookies[who] = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
    }
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  beforeEach(async () => {
    await ds.getRepository(ClubImage).delete({ clubId: In([club.id, other.id]) });
    storage.files.clear();
  });

  it('el dueño sube el logo: queda en WebP achicado y la vista trae su URL', async () => {
    const r = await upload('owner', 'put', `${base()}/logo`);
    expect(r.status).toBe(200);
    const [key] = storage.keys();
    expect(r.body).toEqual({
      logo: { url: `${PUBLIC_URL}/${key}`, width: 512, height: 341 },
      banner: null,
      photos: [],
    });
    expect((await sharp(storage.files.get(key)).metadata()).format).toBe('webp');
  });

  it('cambiar el banner borra el archivo viejo; borrarlo no deja nada', async () => {
    await upload('owner', 'put', `${base()}/banner`);
    const [first] = storage.keys();
    await upload('owner', 'put', `${base()}/banner`);
    expect(storage.keys()).toHaveLength(1);
    expect(storage.keys()[0]).not.toBe(first);
    expect(await rows('banner')).toHaveLength(1);

    const r = await as('owner').delete(`${base()}/banner`);
    expect([r.status, r.body.banner, storage.keys(), await rows()]).toEqual([200, null, [], []]);
  });

  it(`no deja pasar de ${MAX_PHOTOS} fotos, ni con dos subidas a la vez`, async () => {
    for (let i = 0; i < MAX_PHOTOS - 1; i++)
      expect((await upload('owner', 'post', `${base()}/photos`)).status).toBe(201);
    const both = await Promise.all([1, 2].map(() => upload('owner', 'post', `${base()}/photos`)));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)?.body.code).toBe('PHOTO_LIMIT');
    expect(await rows('photo')).toHaveLength(MAX_PHOTOS);
    // La que no entró no deja su archivo suelto.
    expect(storage.keys()).toHaveLength(MAX_PHOTOS);

    const r = await upload('owner', 'post', `${base()}/photos`);
    expect([r.status, r.body.code]).toEqual([409, 'PHOTO_LIMIT']);
  });

  it('reordena las fotos y el orden queda al volver a pedirlas', async () => {
    for (let i = 0; i < 3; i++) await upload('owner', 'post', `${base()}/photos`);
    const ids: string[] = (await as('owner').get(base())).body.photos.map((p: { id: string }) => p.id);
    const reversed = [...ids].reverse();
    expect((await as('owner').put(`${base()}/photos/order`, { ids: reversed })).status).toBe(200);
    expect((await as('staff').get(base())).body.photos.map((p: { id: string }) => p.id)).toEqual(reversed);
  });

  it('reordenar con una foto de menos o repetida no cambia nada', async () => {
    for (let i = 0; i < 2; i++) await upload('owner', 'post', `${base()}/photos`);
    const ids: string[] = (await as('owner').get(base())).body.photos.map((p: { id: string }) => p.id);
    for (const bad of [[ids[1]], [ids[1], ids[1]]]) {
      const r = await as('owner').put(`${base()}/photos/order`, { ids: bad });
      expect([r.status, r.body.code]).toEqual([409, 'PHOTO_ORDER_MISMATCH']);
    }
    expect((await as('owner').get(base())).body.photos.map((p: { id: string }) => p.id)).toEqual(ids);
  });

  it('borrar una foto borra su archivo', async () => {
    await upload('owner', 'post', `${base()}/photos`);
    const [p] = (await as('owner').get(base())).body.photos;
    const r = await as('owner').delete(`${base()}/photos/${p.id}`);
    expect([r.status, r.body.photos, storage.keys()]).toEqual([200, [], []]);
  });

  it('el encargado ve las fotos pero no las cambia, y su archivo no se guarda', async () => {
    await upload('owner', 'put', `${base()}/logo`);
    expect((await as('staff').get(base())).body.logo).not.toBeNull();
    expect((await upload('staff', 'put', `${base()}/logo`)).status).toBe(403);
    expect((await upload('staff', 'post', `${base()}/photos`)).status).toBe(403);
    expect((await as('staff').delete(`${base()}/logo`)).status).toBe(403);
    expect(storage.keys()).toHaveLength(1);
  });

  it('el dueño de otro club no ve ni toca estas fotos (404)', async () => {
    await upload('owner', 'post', `${base()}/photos`);
    const [p] = (await as('owner').get(base())).body.photos;
    expect((await as('intruso').get(base())).status).toBe(404);
    expect((await upload('intruso', 'put', `${base()}/logo`)).status).toBe(404);
    // Con la ruta de su propio club, una foto ajena tampoco existe.
    expect((await as('intruso').delete(`${base(other)}/photos/${p.id}`)).status).toBe(404);
    expect(await rows('photo')).toHaveLength(1);
  });

  it('rechaza lo que no es una imagen, el pedido sin archivo y una foto de más de 10 MB', async () => {
    const fake = await upload('owner', 'put', `${base()}/logo`, Buffer.from('%PDF-1.7 no soy una foto'), 'logo.jpg');
    expect([fake.status, fake.body.code]).toEqual([400, 'INVALID_IMAGE']);

    const none = await http().put(`${base()}/logo`).set('Cookie', cookies.owner);
    expect([none.status, none.body.code]).toEqual([400, 'NO_FILE']);

    const big = await upload('owner', 'post', `${base()}/photos`, Buffer.alloc(10 * 1024 * 1024 + 1));
    expect([big.status, big.body.code]).toEqual([413, 'IMAGE_TOO_LARGE']);

    expect([await rows(), storage.keys()]).toEqual([[], []]);
  });

  it('si el almacenamiento falla, no queda nada guardado en la base', async () => {
    storage.failNextPut = true;
    const r = await upload('owner', 'post', `${base()}/photos`);
    expect([r.status, r.body.code]).toEqual([503, 'STORAGE_UNAVAILABLE']);
    expect(await rows()).toEqual([]);
  });

  it('la web del jugador recibe el logo, el banner y las fotos en orden', async () => {
    await upload('owner', 'put', `${base()}/logo`);
    await upload('owner', 'put', `${base()}/banner`);
    await upload('owner', 'post', `${base()}/photos`);
    const r = await http().get(`/public/clubs/${club.slug}`);
    expect(r.body).toMatchObject({
      logoUrl: expect.stringMatching(`^${PUBLIC_URL}/img/[0-9a-f-]{36}\\.webp$`),
      bannerUrl: expect.stringMatching(`^${PUBLIC_URL}/img/[0-9a-f-]{36}\\.webp$`),
      photos: [{ url: expect.any(String), width: 1200, height: 800 }],
    });
    expect(r.body.photos[0]).not.toHaveProperty('id');

    const empty = await http().get(`/public/clubs/${other.slug}`);
    expect([empty.body.logoUrl, empty.body.bannerUrl, empty.body.photos]).toEqual([null, null, []]);
  });
});
