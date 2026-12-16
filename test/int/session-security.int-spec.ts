/**
 * Cerrar sesión anula esa sesión en el servidor (una copia deja de servir) sin tocar los otros dispositivos,
 * y varias contraseñas mal frenan el login de esa cuenta un rato.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { MAX_FAILED_LOGINS } from '@/auth/auth.service';
import { PasswordLinkService } from '@/auth/password-link/password-link.service';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { User } from '@/users/user.entity';
import { adminLogin, cookieOf } from './admin-login';

const DOMAIN = '@test-session-security.test';
const mail = (who: string) => `${who}${DOMAIN}`;
const PASSWORD = 'una-clave-de-prueba';
const CLUB_PEOPLE = ['sale', 'bloqueada', 'paralelo', 'acierta', 'con-link'].map(mail);
const PEOPLE = [...CLUB_PEOPLE, mail('equipo')];

describe('Cierre de sesión y bloqueo por cuenta', () => {
  let app: INestApplication;
  let ds: DataSource;

  const http = () => request(app.getHttpServer());
  const login = (email: string, password = PASSWORD) => http().post('/auth/login').send({ email, password });
  const meStatus = async (cookie: string) => (await http().get('/auth/me').set('Cookie', cookie)).status;
  const failTimes = async (email: string, times: number) => {
    for (let i = 0; i < times; i++) expect((await login(email, 'cualquiera')).status).toBe(401);
  };
  const clean = async () => {
    await ds.query(`DELETE FROM login_failures WHERE email LIKE $1`, [`%${DOMAIN}`]);
    await ds.query(
      `DELETE FROM admin_audit_log WHERE detail->>'email' LIKE $1 OR actor_user_id IN (SELECT id FROM users WHERE email LIKE $1)`,
      [`%${DOMAIN}`],
    );
    await ds.getRepository(User).delete({ email: In(PEOPLE) });
  };

  beforeAll(async () => {
    // El límite de 5 por minuto por IP no es lo que se prueba acá.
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
    await ds
      .getRepository(User)
      .save([
        ...CLUB_PEOPLE.map((email) => ({ email, name: email, passwordHash })),
        { email: mail('equipo'), name: 'Equipo', passwordHash, platformRole: 'superadmin' as const },
      ]);
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('panel: una sesión copiada deja de servir al cerrar sesión, y la de otro dispositivo sigue', async () => {
    const phone = cookieOf(await login(mail('sale')), 'py_session');
    const desk = cookieOf(await login(mail('sale')), 'py_session');
    expect(await meStatus(phone)).toBe(200);
    expect((await http().post('/auth/logout').set('Cookie', phone)).status).toBe(204);
    expect(await meStatus(phone)).toBe(401);
    expect(await meStatus(desk)).toBe(200);
    // Volver a entrar enseguida da una sesión nueva que sirve.
    expect(await meStatus(cookieOf(await login(mail('sale')), 'py_session'))).toBe(200);
  });

  it('admin: una sesión copiada deja de servir al cerrar sesión, y salir sin sesión no falla', async () => {
    const { cookie } = await adminLogin(http, mail('equipo'), PASSWORD);
    const me = async () => (await http().get('/admin/auth/me').set('Cookie', cookie)).status;
    expect(await me()).toBe(200);
    expect((await http().post('/admin/auth/logout').set('Cookie', cookie)).status).toBe(204);
    expect(await me()).toBe(401);
    for (const c of [cookie, 'py_admin_session=inventada', ''])
      expect((await http().post('/admin/auth/logout').set('Cookie', c)).status).toBe(204);
  });

  it(`con ${MAX_FAILED_LOGINS} contraseñas mal se bloquea aunque la próxima sea la buena, y a los 15 min se libera`, async () => {
    const email = mail('bloqueada');
    const open = cookieOf(await login(email), 'py_session');
    await failTimes(email, MAX_FAILED_LOGINS);
    // Con otras mayúsculas es la misma cuenta, y el admin comparte el contador.
    for (const r of [
      await login(email.toUpperCase()),
      await http().post('/admin/auth/login').send({ email, password: PASSWORD }),
    ])
      expect([r.status, r.body.code]).toEqual([429, 'TOO_MANY_ATTEMPTS']);
    // Quien ya estaba adentro sigue trabajando.
    expect(await meStatus(open)).toBe(200);
    await ds.query(`UPDATE login_failures SET created_at = created_at - interval '16 minutes' WHERE email = $1`, [
      email,
    ]);
    expect((await login(email)).status).toBe(200);
  });

  it('un email que no existe se bloquea igual: no revela qué cuentas hay', async () => {
    await failTimes(mail('nadie'), MAX_FAILED_LOGINS);
    expect((await login(mail('nadie'))).status).toBe(429);
  });

  it('con muchos intentos a la vez tampoco se pasa del tope', async () => {
    const rs = await Promise.all(Array.from({ length: 15 }, () => login(mail('paralelo'), 'cualquiera')));
    expect(rs.filter((r) => r.status === 401)).toHaveLength(MAX_FAILED_LOGINS);
    expect(rs.filter((r) => r.status === 429)).toHaveLength(15 - MAX_FAILED_LOGINS);
  });

  it('entrar bien pone el contador en cero', async () => {
    await failTimes(mail('acierta'), MAX_FAILED_LOGINS - 1);
    expect((await login(mail('acierta'))).status).toBe(200);
    await failTimes(mail('acierta'), MAX_FAILED_LOGINS - 1);
    expect((await login(mail('acierta'))).status).toBe(200);
  });

  it('elegir una contraseña nueva con el link levanta el bloqueo', async () => {
    const email = mail('con-link');
    await failTimes(email, MAX_FAILED_LOGINS);
    const { id } = await ds.getRepository(User).findOneByOrFail({ email });
    const links = app.get(PasswordLinkService);
    const { token } = await links.create(id);
    await links.use(token, 'mi-clave-nueva', { ip: '10.0.0.1', userAgent: 'jest' });
    expect((await login(email, 'mi-clave-nueva')).status).toBe(200);
  });
});
