/**
 * 2FA del admin (TOTP), por HTTP: sin el código no hay sesión, configuración con QR y códigos de respaldo,
 * códigos que no se reusan, freno por intentos y "cerrar todas las sesiones".
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AdminAudit } from '@/admin/admin-audit.entity';
import { MAX_FAILED_CODES } from '@/admin/admin-two-factor.service';
import { AppModule } from '@/app.module';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { User } from '@/users/user.entity';
import { adminLogin, appCode, cookieOf, resetTotp } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const mail = (who: string) => `${who}@test-admin-2fa.test`;
const PEOPLE = ['ana', 'beto', 'caro', 'dani', 'eli', 'fede'].map(mail);

describe('Admin: 2FA', () => {
  let app: INestApplication;
  let ds: DataSource;
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());

  const password = (who: string) =>
    http()
      .post('/admin/auth/login')
      .send({ email: mail(who), password: PASSWORD });
  const pendingOf = async (who: string) => cookieOf(await password(who), 'py_admin_2fa');
  const clean = async () => {
    const users = await ds.getRepository(User).findBy({ email: In(PEOPLE) });
    if (users.length) await ds.getRepository(AdminAudit).delete({ actorUserId: In(users.map((u) => u.id)) });
    await ds.query(`DELETE FROM admin_audit_log WHERE detail->>'email' LIKE '%@test-admin-2fa.test'`);
    await ds.getRepository(User).delete({ email: In(PEOPLE) });
  };

  beforeAll(async () => {
    // El límite de 5 por minuto (por ruta e IP) no es lo que se prueba acá, y todo sale de la misma IP.
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: () => ({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 }) })
      .compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    await clean();
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const email of PEOPLE) {
      const u = await ds.getRepository(User).save({ email, name: email, passwordHash, platformRole: 'superadmin' });
      ids[email.split('@')[0]] = u.id;
    }
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('la contraseña sola no da sesión: pide configurar la app y el pase no abre el admin', async () => {
    const r = await password('ana');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ next: 'setup' });
    expect(cookieOf(r, 'py_admin_session')).toBe('');
    const pending = cookieOf(r, 'py_admin_2fa');
    expect(pending).not.toBe('');
    // Ni con su nombre ni disfrazado de sesión.
    expect((await http().get('/admin/clubs').set('Cookie', pending)).status).toBe(401);
    const disguised = pending.replace('py_admin_2fa=', 'py_admin_session=');
    expect((await http().get('/admin/auth/me').set('Cookie', disguised)).status).toBe(401);
  });

  it('primera vez: QR, confirmar con un código, 10 códigos de respaldo y sesión', async () => {
    const pending = await pendingOf('ana');
    const setup = await http().post('/admin/auth/2fa/setup').set('Cookie', pending);
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUrl).toContain('otpauth://totp/Pelota%20Ya%20Admin%3Aana%40test-admin-2fa.test');
    expect(setup.body.qrSvg).toMatch(/^<svg/);
    // El secreto se guarda cifrado, no en base32.
    const stored = await ds
      .getRepository(User)
      .createQueryBuilder('u')
      .addSelect('u.totpSecret')
      .where('u.id = :id', { id: ids.ana })
      .getOneOrFail();
    expect(stored.totpSecret).toMatch(/^v1\./);
    expect(stored.totpSecret).not.toContain(setup.body.secret);

    const wrong = await http().post('/admin/auth/2fa/confirm').set('Cookie', pending).send({ code: '000000' });
    expect([wrong.status, wrong.body.code]).toEqual([401, 'BAD_CODE']);

    const ok = await http()
      .post('/admin/auth/2fa/confirm')
      .set('Cookie', pending)
      .send({ code: appCode(setup.body.secret) });
    expect(ok.status).toBe(200);
    expect(ok.body.backupCodes).toHaveLength(10);
    expect(ok.body.backupCodes[0]).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);
    const session = cookieOf(ok, 'py_admin_session');
    expect((await http().get('/admin/auth/me').set('Cookie', session)).body.email).toBe(mail('ana'));
    // El middleware del admin mira un aviso sin token: el token no sale del host de la API.
    expect(cookieOf(ok, 'py_admin')).toBe('py_admin=1');
    expect((await http().get('/admin/auth/me').set('Cookie', 'py_admin=1')).status).toBe(401);
    // Salir borra el token y el aviso.
    const out = await http().post('/admin/auth/logout').set('Cookie', session);
    const cleared = ((out.headers['set-cookie'] as unknown as string[]) ?? []).filter((c) =>
      c.includes('Expires=Thu, 01 Jan 1970'),
    );
    expect(cleared.map((c) => c.split('=')[0]).sort()).toEqual(['py_admin', 'py_admin_2fa', 'py_admin_session']);
    // Ya configurada: no se puede volver a pedir el QR.
    const again = await http()
      .post('/admin/auth/2fa/setup')
      .set('Cookie', await pendingOf('ana'));
    expect([again.status, again.body.code]).toEqual([409, 'TWO_FACTOR_ALREADY_ENABLED']);
  });

  it('después: el código de la app da sesión una sola vez (no se reusa)', async () => {
    const { secret, step } = await adminLogin(http, mail('beto'), PASSWORD);
    const r = await password('beto');
    expect(r.body).toEqual({ next: 'totp' });
    const pending = cookieOf(r, 'py_admin_2fa');
    // El código de ahora ya lo usó al configurar: se acepta el siguiente (reloj adelantado), no el mismo.
    const reused = await http()
      .post('/admin/auth/2fa/verify')
      .set('Cookie', pending)
      .send({ code: appCode(secret, step) });
    expect([reused.status, reused.body.code]).toEqual([401, 'BAD_CODE']);
    const next = await http()
      .post('/admin/auth/2fa/verify')
      .set('Cookie', pending)
      .send({ code: appCode(secret, step + 1) });
    expect(next.status).toBe(200);
    expect(cookieOf(next, 'py_admin_session')).not.toBe('');
    const twice = await http()
      .post('/admin/auth/2fa/verify')
      .set('Cookie', pending)
      .send({ code: appCode(secret, step + 1) });
    expect(twice.status).toBe(401);
  });

  it('un código de respaldo sirve una sola vez, con o sin guion y mayúsculas', async () => {
    const { backupCodes } = await adminLogin(http, mail('caro'), PASSWORD);
    const code = backupCodes[0];
    const pending = await pendingOf('caro');
    const r = await http()
      .post('/admin/auth/2fa/verify')
      .set('Cookie', pending)
      .send({ code: code.replace('-', '').toUpperCase() });
    expect(r.status).toBe(200);
    const again = await http()
      .post('/admin/auth/2fa/verify')
      .set('Cookie', await pendingOf('caro'))
      .send({ code });
    expect(again.status).toBe(401);
    const used = await ds.getRepository(AdminAudit).findOneBy({ actorUserId: ids.caro, action: 'backup_code_used' });
    expect(used?.detail).toEqual({ left: 9 });
  });

  it(`después de ${MAX_FAILED_CODES} códigos mal en 15 min, frena aunque el código sea bueno`, async () => {
    await resetTotp(ds, [ids.dani]);
    const { secret, step } = await adminLogin(http, mail('dani'), PASSWORD);
    await ds.getRepository(AdminAudit).insert(
      Array.from({ length: MAX_FAILED_CODES }, () => ({
        actorUserId: ids.dani,
        action: 'two_factor_failed' as const,
        clubId: null,
        ip: null,
        detail: { kind: 'totp' },
      })),
    );
    const r = await http()
      .post('/admin/auth/2fa/verify')
      .set('Cookie', await pendingOf('dani'))
      .send({ code: appCode(secret, step + 1) });
    expect([r.status, r.body.code]).toEqual([429, 'TOO_MANY_ATTEMPTS']);
  });

  it('con muchos códigos mal a la vez, igual no pasan más de 10', async () => {
    await adminLogin(http, mail('eli'), PASSWORD);
    const pending = await pendingOf('eli');
    const results = await Promise.all(
      Array.from({ length: 15 }, () =>
        http().post('/admin/auth/2fa/verify').set('Cookie', pending).send({ code: '000000' }),
      ),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((x) => x === 401)).toHaveLength(MAX_FAILED_CODES);
    expect(statuses.filter((x) => x === 429)).toHaveLength(15 - MAX_FAILED_CODES);
  });

  it('cerrar todas las sesiones también anula un pase a medio usar', async () => {
    const { cookie, step, secret } = await adminLogin(http, mail('fede'), PASSWORD);
    const pending = await pendingOf('fede');
    expect((await http().post('/admin/auth/sessions/revoke').set('Cookie', cookie)).status).toBe(204);
    const r = await http()
      .post('/admin/auth/2fa/verify')
      .set('Cookie', pending)
      .send({ code: appCode(secret, step + 1) });
    expect([r.status, r.body.code]).toEqual([401, 'TWO_FACTOR_EXPIRED']);
  });

  it('sin pase (o vencido) el segundo paso pide la contraseña de nuevo', async () => {
    const r = await http().post('/admin/auth/2fa/verify').send({ code: '123456' });
    expect([r.status, r.body.code]).toEqual([401, 'TWO_FACTOR_EXPIRED']);
  });

  it('cerrar todas las sesiones invalida las de todos los dispositivos, incluida la actual', async () => {
    // Dos sesiones de ana: la de la confirmación y otra con un código de respaldo.
    await resetTotp(ds, [ids.ana]);
    const first = await adminLogin(http, mail('ana'), PASSWORD);
    const second = await http()
      .post('/admin/auth/2fa/verify')
      .set('Cookie', await pendingOf('ana'))
      .send({ code: first.backupCodes[0] });
    const other = cookieOf(second, 'py_admin_session');
    for (const c of [first.cookie, other])
      expect((await http().get('/admin/auth/me').set('Cookie', c)).status).toBe(200);
    expect((await http().post('/admin/auth/sessions/revoke').set('Cookie', first.cookie)).status).toBe(204);
    for (const c of [first.cookie, other])
      expect((await http().get('/admin/auth/me').set('Cookie', c)).status).toBe(401);
    const log = await ds.getRepository(AdminAudit).findOneBy({ actorUserId: ids.ana, action: 'sessions_revoked' });
    expect(log).not.toBeNull();
  });
});
