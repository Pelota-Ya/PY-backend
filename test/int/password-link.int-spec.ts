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
import { AdminAudit } from '@/admin/admin-audit.entity';
import { AppModule } from '@/app.module';
import { AuthService } from '@/auth/auth.service';
import { PASSWORD_LINK_SAVES_PER_MINUTE } from '@/auth/password-link/password-link.controller';
import { PasswordLinkService } from '@/auth/password-link/password-link.service';
import { isApiError } from '@/common/api-error';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { User } from '@/users/user.entity';

const mail = (who: string) => `${who}@test-password-link.test`;
const PASSWORD = 'una-clave-de-prueba';
const PEOPLE = ['sin-clave', 'con-sesion', 'nuevo', 'por-http', 'del-equipo', 'sesion-vieja'].map(mail);
const FROM = { ip: '10.0.0.1', userAgent: 'jest' };
const SLUG = 'test-password-link';
const HOUR = 3_600_000;

describe('Link de contraseña del dueño', () => {
  let app: INestApplication;
  let ds: DataSource;

  const http = () => request(app.getHttpServer());
  let links: PasswordLinkService;
  const clean = async () => {
    await ds.query(
      `DELETE FROM admin_audit_log WHERE action = 'password_link_used' AND actor_user_id IN (SELECT id FROM users WHERE email = ANY($1))`,
      [PEOPLE],
    );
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
      for (const [password, status] of [
        ['', 400],
        ['cualquier-cosa', 401],
        ['null', 401],
      ] as const) {
        const r = await http()
          .post('/auth/login')
          .send({ email: mail('sin-clave'), password });
        expect(r.status).toBe(status);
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
      await links.use(token, 'mi-clave-nueva', FROM);

      expect(await loginStatus(mail('nuevo'), 'mi-clave-nueva')).toBe(200);
      const after = await ds.getRepository(User).findOneByOrFail({ id: owner.id });
      expect(after.sessionVersion).toBe(before.sessionVersion + 1);
      const [link] = await ds.query<{ password_link_expires_at: Date | null }[]>(
        `SELECT password_link_expires_at FROM users WHERE id = $1`,
        [owner.id],
      );
      expect(link.password_link_expires_at).toBeNull();
      await expectInvalid(links.use(token, 'otra-clave-mas', FROM));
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
      await expectInvalid(links.use(token, 'clave-tarde-1', FROM, new Date(now.getTime() + 73 * HOUR)));
    });

    it('dos usos a la vez: entra uno solo', async () => {
      const { token } = await links.create(owner.id);
      const results = await Promise.allSettled([
        links.use(token, 'clave-uno-1', FROM),
        links.use(token, 'clave-dos-2', FROM),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected');
      expect(isApiError(lost?.reason, 'LINK_INVALID')).toBe(true);
    });

    it('un link inventado o de un usuario dado de baja no sirve', async () => {
      await expectInvalid(links.preview('x'.repeat(43)));
      await expectInvalid(links.preview('no-es-un-link'));
      const { token } = await links.create(owner.id);
      await ds.getRepository(User).update({ id: owner.id }, { active: false });
      try {
        await expectInvalid(links.use(token, 'clave-de-baja', FROM));
      } finally {
        await ds.getRepository(User).update({ id: owner.id }, { active: true });
      }
    });

    it('nunca sirve para una cuenta del equipo (esas entran al admin con 2FA)', async () => {
      const team = await ds
        .getRepository(User)
        .save({ email: mail('del-equipo'), name: 'Del Equipo', passwordHash: null, platformRole: 'support' });
      const { token } = await links.create(team.id);
      await expectInvalid(links.preview(token));
      await expectInvalid(links.use(token, 'clave-del-equipo', FROM));
    });

    it('usarlo queda en la auditoría del club: quién, cuándo y desde dónde, sin la contraseña', async () => {
      const { token } = await links.create(owner.id);
      await links.use(token, 'clave-auditada', FROM);
      const log = await ds.getRepository(AdminAudit).findBy({ actorUserId: owner.id, action: 'password_link_used' });
      const last = log.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      expect(last).toMatchObject({ ip: '10.0.0.1', detail: { userAgent: 'jest' } });
      expect(last.clubId).not.toBeNull();
      expect(JSON.stringify(log)).not.toContain('clave-auditada');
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

    it('una contraseña de más de 72 bytes no entra (bcrypt cortaría el resto)', async () => {
      const { token } = await links.create(owner.id);
      for (const password of ['a'.repeat(73), 'ñ'.repeat(37)]) {
        expect((await http().post(url(token)).send({ password })).status).toBe(400);
      }
      expect(
        (
          await http()
            .post(url(token))
            .send({ password: 'ñ'.repeat(36) })
        ).status,
      ).toBe(200);
    });

    it('no queda en ninguna caché', async () => {
      const { token } = await links.create(owner.id);
      expect((await http().get(url(token))).headers['cache-control']).toBe('no-store');
      expect((await http().post(url(token)).send({ password: 'clave-sin-cache' })).headers['cache-control']).toBe(
        'no-store',
      );
    });

    it('cambiarla por el link cierra la sesión que estaba abierta, y la cookie del panel no abre el admin', async () => {
      await ds
        .getRepository(User)
        .save({ email: mail('sesion-vieja'), name: 'Sesión Vieja', passwordHash: await bcrypt.hash(PASSWORD, 4) });
      const auth = app.get(AuthService);
      // La sesión que tenía abierta (sin pasar por /auth/login, que tiene límite por minuto).
      const user = (await auth.verifyCredentials(mail('sesion-vieja'), PASSWORD))!;
      const old = `py_session=${await auth.sessionToken(user)}`;
      const { token } = await links.create(user.id);
      const r = await http().post(url(token)).send({ password: 'clave-de-reemplazo' });
      const fresh = (r.headers['set-cookie'] as unknown as string[])[0].split(';')[0];

      expect((await http().get('/auth/me').set('Cookie', old)).status).toBe(401);
      expect((await http().get('/auth/me').set('Cookie', fresh)).status).toBe(200);
      expect(await auth.verifyCredentials(mail('sesion-vieja'), PASSWORD)).toBeNull();
      expect((await http().get('/admin/auth/me').set('Cookie', fresh)).status).toBe(401);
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
