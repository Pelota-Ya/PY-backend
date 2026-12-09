/**
 * Link para que el dueño elija su contraseña (docs/planes/2026-12-09-link-contrasena-dueno.md):
 * dueños sin contraseña, el link de un solo uso y el cierre de sesiones al cambiarla.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { PASSWORD_LINK_SAVES_PER_MINUTE } from '@/auth/password-link/password-link.controller';
import { PasswordLinkService } from '@/auth/password-link/password-link.service';
import { isApiError } from '@/common/api-error';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { User } from '@/users/user.entity';

const mail = (who: string) => `${who}@test-password-link.test`;
const PASSWORD = 'una-clave-de-prueba';
const PEOPLE = ['sin-clave', 'con-sesion', 'nuevo', 'por-http'].map(mail);
const SLUG = 'test-password-link';
const HOUR = 3_600_000;

describe('Link de contraseña del dueño', () => {
  let app: INestApplication;
  let ds: DataSource;

  const http = () => request(app.getHttpServer());
  let links: PasswordLinkService;
  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    await ds.getRepository(User).delete({ email: In(PEOPLE) });
  };
  const loginStatus = async (email: string, password: string) =>
    (await http().post('/auth/login').send({ email, password })).status;
  /** El link no sirve: LINK_INVALID, nunca otro error. */
  const expectInvalid = async (p: Promise<unknown>) =>
    expect(
      await p.then(
        () => 'sirvió',
        (e: unknown) => isApiError(e, 'LINK_INVALID'),
      ),
    ).toBe(true);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    links = app.get(PasswordLinkService);
    await clean();
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  describe('sesiones del panel', () => {
    it('subir la versión de sesión saca a las sesiones del panel abiertas antes', async () => {
      await ds
        .getRepository(User)
        .save({ email: mail('con-sesion'), name: 'Con Sesión', passwordHash: await bcrypt.hash(PASSWORD, 4) });
      const login = await http()
        .post('/auth/login')
        .send({ email: mail('con-sesion'), password: PASSWORD });
      const cookie = (login.headers['set-cookie']?.[0] ?? '').split(';')[0];
      expect((await http().get('/auth/me').set('Cookie', cookie)).status).toBe(200);

      await ds.getRepository(User).increment({ email: mail('con-sesion') }, 'sessionVersion', 1);
      expect((await http().get('/auth/me').set('Cookie', cookie)).status).toBe(401);
    });
  });

  describe('dueño sin contraseña', () => {
    it('no puede entrar al panel con ninguna contraseña, ni vacía', async () => {
      await ds.getRepository(User).save({ email: mail('sin-clave'), name: 'Sin Clave', passwordHash: null });
      for (const password of ['', 'cualquier-cosa', 'null']) {
        const r = await http()
          .post('/auth/login')
          .send({ email: mail('sin-clave'), password });
        expect([400, 401]).toContain(r.status);
        expect(r.headers['set-cookie']).toBeUndefined();
      }
    });
  });

  describe('el link', () => {
    let owner: User;

    beforeAll(async () => {
      owner = await ds.getRepository(User).save({ email: mail('nuevo'), name: 'Dueño Nuevo', passwordHash: null });
      const club = await ds
        .getRepository(Club)
        .save({ name: 'Club del Link', slug: SLUG, address: '-', city: '-', lifecycle: 'onboarding' });
      await ds.getRepository(ClubMember).save({ userId: owner.id, clubId: club.id, role: 'owner' });
    });

    it('muestra el nombre del dueño y del club, y mirarlo no lo gasta', async () => {
      const { token } = await links.create(owner.id);
      expect(await links.preview(token)).toEqual({ name: 'Dueño Nuevo', clubName: 'Club del Link' });
      expect(await links.preview(token)).toEqual({ name: 'Dueño Nuevo', clubName: 'Club del Link' });
    });

    it('en la base queda el hash, nunca el link', async () => {
      const { token } = await links.create(owner.id);
      const [row] = await ds.query<{ password_link_hash: string }[]>(
        `SELECT password_link_hash FROM users WHERE id = $1`,
        [owner.id],
      );
      expect(row.password_link_hash).not.toContain(token);
    });

    it('con el link elige la contraseña, entra con ella y el link no sirve más', async () => {
      const { token } = await links.create(owner.id);
      const before = await ds.getRepository(User).findOneByOrFail({ id: owner.id });
      await links.use(token, 'mi-clave-nueva');

      expect(await loginStatus(mail('nuevo'), 'mi-clave-nueva')).toBe(200);
      const after = await ds.getRepository(User).findOneByOrFail({ id: owner.id });
      expect(after.sessionVersion).toBe(before.sessionVersion + 1);
      expect(after.passwordLinkExpiresAt).toBeNull();
      await expectInvalid(links.use(token, 'otra-clave-mas'));
      await expectInvalid(links.preview(token));
    });

    it('generar uno nuevo anula el anterior', async () => {
      const viejo = await links.create(owner.id);
      const nuevo = await links.create(owner.id);
      await expectInvalid(links.preview(viejo.token));
      expect((await links.preview(nuevo.token)).name).toBe('Dueño Nuevo');
    });

    it('vence a las 72 horas', async () => {
      const now = new Date();
      const { token, expiresAt } = await links.create(owner.id, now);
      expect(expiresAt.getTime() - now.getTime()).toBe(72 * HOUR);
      expect((await links.preview(token, new Date(now.getTime() + 71 * HOUR))).name).toBe('Dueño Nuevo');
      await expectInvalid(links.preview(token, new Date(now.getTime() + 72 * HOUR)));
      await expectInvalid(links.use(token, 'clave-tarde-1', new Date(now.getTime() + 73 * HOUR)));
    });

    it('dos usos a la vez: entra uno solo', async () => {
      const { token } = await links.create(owner.id);
      const results = await Promise.allSettled([links.use(token, 'clave-uno-1'), links.use(token, 'clave-dos-2')]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });

    it('un link inventado o de un usuario dado de baja no sirve', async () => {
      await expectInvalid(links.preview('x'.repeat(43)));
      await expectInvalid(links.preview('no-es-un-link'));
      const { token } = await links.create(owner.id);
      await ds.getRepository(User).update({ id: owner.id }, { active: false });
      await expectInvalid(links.use(token, 'clave-de-baja'));
      await ds.getRepository(User).update({ id: owner.id }, { active: true });
    });
  });

  describe('por HTTP (pantalla del panel)', () => {
    let owner: User;
    const url = (token: string) => `/auth/password-link/${token}`;
    const LINK_INVALID = {
      statusCode: 410,
      code: 'LINK_INVALID',
      message: 'Este link ya no sirve. Pedinos uno nuevo por WhatsApp.',
    };

    beforeAll(async () => {
      owner = await ds.getRepository(User).save({ email: mail('por-http'), name: 'Dueño HTTP', passwordHash: null });
    });

    it('GET muestra a quién es, sin datos de más', async () => {
      const { token } = await links.create(owner.id);
      const r = await http().get(url(token));
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ name: 'Dueño HTTP', clubName: null });
    });

    it('una contraseña corta no gasta el link', async () => {
      const { token } = await links.create(owner.id);
      const r = await http().post(url(token)).send({ password: 'corta' });
      expect(r.status).toBe(400);
      expect((await http().get(url(token))).status).toBe(200);
    });

    it('POST guarda la contraseña y deja al dueño adentro del panel; el link no sirve más', async () => {
      const { token } = await links.create(owner.id);
      const r = await http().post(url(token)).send({ password: 'clave-por-http' });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ id: owner.id, email: mail('por-http') });
      const cookie = (r.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('py_session='));
      expect(cookie).toBeDefined();
      expect((await http().get('/auth/me').set('Cookie', cookie!.split(';')[0])).status).toBe(200);

      const again = await http().post(url(token)).send({ password: 'clave-por-http-2' });
      expect(again.status).toBe(410);
      expect(again.body).toEqual(LINK_INVALID);
      expect(again.headers['set-cookie']).toBeUndefined();
    });

    it('un link inventado da 410, no 404 ni 500', async () => {
      const r = await http().get(url('no-es-un-link'));
      expect(r.body).toEqual(LINK_INVALID);
    });

    it('tiene límite de intentos', async () => {
      const post = () =>
        http()
          .post(url('x'.repeat(43)))
          .send({ password: 'clave-cualquiera' });
      for (let i = 0; i < PASSWORD_LINK_SAVES_PER_MINUTE; i++) await post();
      expect((await post()).status).toBe(429);
    });
  });
});
