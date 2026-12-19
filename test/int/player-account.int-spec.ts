/** Cuenta del jugador: registro con email, entrada con Google, y que su sesión no se mezcle con la del panel ni el admin. */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { MAX_FAILED_LOGINS } from '@/auth/auth.service';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { type GoogleIdentity, GoogleTokenService } from '@/public/player/google-token.service';
import { PlayerAuthService } from '@/public/player/player-auth.service';
import { User } from '@/users/user.entity';
import { cookieOf } from './admin-login';

const DOMAIN = '@test-player-account.test';
const mail = (who: string) => `${who}${DOMAIN}`;
const PASSWORD = 'una-clave-de-prueba';
const JWT_SHAPE = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.ZmlybWE';

describe('Cuenta del jugador', () => {
  let app: INestApplication;
  let ds: DataSource;
  let identity: GoogleIdentity;

  const http = () => request(app.getHttpServer());
  const post = (path: string, body: object) => http().post(`/public/player/${path}`).send(body);
  const register = (email: string, over: object = {}) =>
    post('register', { name: 'Ana Pérez', email, password: PASSWORD, ...over });
  const google = (who: GoogleIdentity) => {
    identity = who;
    return post('google', { credential: JWT_SHAPE });
  };
  const session = (r: request.Response) => cookieOf(r, 'py_player_session');
  const me = async (cookie: string) => (await http().get('/public/player/me').set('Cookie', cookie)).body.player;
  const clean = async () => {
    await ds.query(`DELETE FROM login_failures WHERE email LIKE $1`, [`%${DOMAIN}`]);
    await ds.query(`DELETE FROM players WHERE email LIKE $1`, [`%${DOMAIN}`]);
    await ds.query(`DELETE FROM users WHERE email LIKE $1`, [`%${DOMAIN}`]);
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: () => ({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 }) })
      .overrideProvider(GoogleTokenService)
      .useValue({ verify: () => Promise.resolve(identity) })
      .compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    await clean();
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('se registra con email, entra, guarda su celular y cierra sesión', async () => {
    const created = await register(` ${mail('ANA')} `);
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ player: { name: 'Ana Pérez', email: mail('ana'), phone: null } });

    const login = await post('login', { email: mail('Ana'), password: PASSWORD });
    expect(login.status).toBe(200);
    const cookie = session(login);
    const saved = await http()
      .patch('/public/player/me')
      .set('Cookie', cookie)
      .send({ name: 'Ana P', phone: '2923 15-456789' });
    expect(saved.status).toBe(200);
    expect(await me(cookie)).toMatchObject({ name: 'Ana P', phone: expect.stringMatching(/^\+549/) });
    expect(
      (await http().patch('/public/player/me').set('Cookie', cookie).send({ name: 'Ana', phone: '12' })).body.code,
    ).toBe('BAD_PHONE');

    expect((await http().post('/public/player/logout').set('Cookie', cookie)).status).toBe(200);
    expect(await me(cookie)).toBeNull();
    // La sesión del registro (otro dispositivo) sigue.
    expect(await me(session(created))).not.toBeNull();
  });

  it('cada visita renueva la sesión, y cerrarla anula también las copias anteriores', async () => {
    const first = session(await register(mail('renueva')));
    await new Promise((r) => setTimeout(r, 1100)); // el vencimiento del token va en segundos
    const visit = await http().get('/public/player/me').set('Cookie', first);
    const renewed = session(visit);
    const payload = (cookie: string) =>
      JSON.parse(Buffer.from(cookie.split('=')[1].split('.')[1], 'base64url').toString()) as {
        exp: number;
        jti: string;
      };
    expect(payload(renewed).exp).toBeGreaterThan(payload(first).exp);
    expect(String(visit.headers['set-cookie'])).toContain(`Max-Age=${400 * 24 * 3600}`);

    // Cierra con la copia vieja: la anulación tiene que durar más que la copia más nueva, o esa reviviría.
    await http().post('/public/player/logout').set('Cookie', first);
    const [row] = await ds.query(`SELECT expires_at FROM revoked_sessions WHERE id = $1`, [payload(first).jti]);
    expect(new Date(row.expires_at).getTime()).toBeGreaterThan(payload(renewed).exp * 1000);
    expect(await me(renewed)).toBeNull();
    expect(await me(first)).toBeNull();
    expect((await http().get('/public/player/me').set('Cookie', first)).headers['set-cookie']).toBeUndefined();
  });

  it('rechaza email repetido, contraseña corta, y sin sesión no guarda nada', async () => {
    expect((await register(mail('repe'))).status).toBe(201);
    const again = await register(mail('REPE'));
    expect([again.status, again.body.code]).toEqual([409, 'EMAIL_TAKEN']);
    expect((await register(mail('corta'), { password: '1234567' })).status).toBe(400);
    expect((await http().patch('/public/player/me').send({ name: 'Ana', phone: '2923456789' })).status).toBe(401);
    expect(await me('')).toBeNull();
  });

  it('con muchas contraseñas mal frena esa cuenta, aunque después ponga la correcta', async () => {
    await register(mail('freno'));
    for (let i = 0; i < MAX_FAILED_LOGINS; i++)
      expect((await post('login', { email: mail('freno'), password: 'otra' })).status).toBe(401);
    expect((await post('login', { email: mail('freno'), password: PASSWORD })).status).toBe(429);
  });

  it('con Google crea la cuenta una vez, y la reconoce aunque cambie de email', async () => {
    const who = { sub: 'g-1', email: mail('google'), name: 'Gonza' };
    const [a, b] = await Promise.all([google(who), google(who)]);
    expect(a.body.player).toEqual({ name: 'Gonza', email: mail('google'), phone: null });
    expect(await me(session(a))).not.toBeNull();
    expect(await me(session(b))).not.toBeNull();
    expect((await google({ ...who, email: mail('nuevo') })).body.player.email).toBe(mail('google'));
    // Sin contraseña no se entra con ninguna.
    expect((await post('login', { email: mail('google'), password: 'x' })).status).toBe(401);
  });

  it('si alguien registró antes un email ajeno, el dueño lo recupera con Google y el otro queda afuera', async () => {
    const intruder = session(await register(mail('victima')));
    await http().patch('/public/player/me').set('Cookie', intruder).send({ name: 'Intruso', phone: '2923456789' });
    const players = app.get(PlayerAuthService);
    const stale = await players.fromToken(intruder.split('=')[1]);
    const owner = await google({ sub: 'g-2', email: mail('victima'), name: '123' });
    // Un guardado del intruso que ya había pasado el control de sesión no pisa los datos del dueño.
    expect(await players.update(stale!, { name: 'Intruso', phone: '2923456789' })).toBeNull();
    expect(await me(session(owner))).toMatchObject({ name: '', phone: null });
    // "123" no sirve como nombre de persona: queda vacío para que lo complete.
    expect(owner.body.player).toEqual({ name: '', email: mail('victima'), phone: null });
    expect(await me(intruder)).toBeNull();
    expect((await post('login', { email: mail('victima'), password: PASSWORD })).status).toBe(401);
    expect(await me(session(owner))).not.toBeNull();
  });

  it('la sesión del jugador no abre el panel ni el admin, y la del panel no sirve como jugador', async () => {
    const token = session(await register(mail('mezcla'))).split('=')[1];
    expect((await http().get('/auth/me').set('Cookie', `py_session=${token}`)).status).toBe(401);
    expect((await http().get('/admin/auth/me').set('Cookie', `py_admin_session=${token}`)).status).toBe(401);

    await ds
      .getRepository(User)
      .save({ email: mail('club'), name: 'Club', passwordHash: await bcrypt.hash(PASSWORD, 4) });
    const panel = cookieOf(
      await http()
        .post('/auth/login')
        .send({ email: mail('club'), password: PASSWORD }),
      'py_session',
    );
    expect(panel).not.toBe('');
    expect(await me(`py_player_session=${panel.split('=')[1]}`)).toBeNull();
  });
});
