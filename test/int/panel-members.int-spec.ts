/**
 * Encargados del club por HTTP: el dueño invita, el encargado elige su
 * contraseña con el link y entra; al quitarlo deja de poder entrar en el momento.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In, Like } from 'typeorm';
import { AdminAudit } from '@/admin/admin-audit.entity';
import { AppModule } from '@/app.module';
import { MAX_STAFF } from '@/club-members/club-staff.service';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { User } from '@/users/user.entity';

const PASSWORD = 'una-clave-de-prueba';
const DOMAIN = '@test-panel-members.test';
const mail = (who: string) => `${who}${DOMAIN}`;
const SLUGS = ['test-panel-members', 'test-panel-members-otro'];

describe('Panel: encargados', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  const cookies: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const login = async (email: string, password = PASSWORD) => {
    const r = await http().post('/auth/login').send({ email, password });
    return { status: r.status, cookie: (r.headers['set-cookie']?.[0] ?? '').split(';')[0] };
  };
  const as = (cookie: string) => ({
    get: (path: string) => http().get(path).set('Cookie', cookie),
    post: (path: string, body: object = {}) => http().post(path).set('Cookie', cookie).send(body),
    delete: (path: string) => http().delete(path).set('Cookie', cookie),
  });
  const members = (c: Club = club) => `/clubs/${c.id}/members`;
  const agenda = (c: Club = club) => `/clubs/${c.id}/agenda?date=2026-12-02`;
  const invite = (body: object, c: Club = club, who = cookies.owner) => as(who).post(members(c), body);
  const setPassword = (token: string) => http().post(`/auth/password-link/${token}`).send({ password: PASSWORD });

  const clean = async () => {
    const users = await ds.getRepository(User).findBy({ email: Like(`%${DOMAIN}`) });
    if (users.length) await ds.getRepository(AdminAudit).delete({ actorUserId: In(users.map((u) => u.id)) });
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: Like(`%${DOMAIN}`) });
  };

  beforeAll(async () => {
    // El límite de invitaciones por minuto no es lo que se prueba acá, y todo sale de la misma IP.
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

    const clubs = ds.getRepository(Club);
    club = await clubs.save({ name: 'Club Encargados', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro Club', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const [who, c] of [
      ['owner', club],
      ['otro-owner', other],
    ] as const) {
      const user = await ds.getRepository(User).save({ email: mail(who), name: 'Dueño', passwordHash });
      await ds.getRepository(ClubMember).save({ clubId: c.id, userId: user.id, role: 'owner' });
      cookies[who] = (await login(mail(who))).cookie;
    }
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('el dueño invita, el encargado elige su contraseña, entra a la agenda y al quitarlo pierde el acceso en el momento', async () => {
    const r = await invite({ name: 'Rita Encargada', email: mail('Rita'), phone: '11 2345-6789' });
    expect(r.status).toBe(201);
    expect(r.body.member).toMatchObject({
      name: 'Rita Encargada',
      email: mail('rita'),
      phone: '+5491123456789',
      role: 'staff',
      status: 'invited',
    });
    expect(r.body.link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // La pantalla del link saluda con el club donde la invitaron.
    const preview = await http().get(`/auth/password-link/${r.body.link.token}`);
    expect(preview.body).toMatchObject({ name: 'Rita Encargada', clubName: 'Club Encargados' });
    expect((await setPassword(r.body.link.token)).status).toBe(200);

    const rita = await login(mail('rita'));
    expect(rita.status).toBe(200);
    expect((await as(rita.cookie).get(agenda())).status).toBe(200);
    // Precios, ajustes y equipo son del dueño.
    expect((await as(rita.cookie).get(members())).status).toBe(403);
    expect((await as(rita.cookie).post(members(), { name: 'Otra', email: mail('otra') })).status).toBe(403);
    expect((await as(rita.cookie).delete(`${members()}/${r.body.member.id}`)).status).toBe(403);
    expect((await as(rita.cookie).post(`/clubs/${club.id}/courts`, {})).status).toBe(403);

    const list = await as(cookies.owner).get(members());
    expect(list.body.map((m: { role: string; status: string }) => `${m.role}:${m.status}`)).toEqual([
      'owner:active',
      'staff:active',
    ]);

    expect((await as(cookies.owner).delete(`${members()}/${r.body.member.id}`)).status).toBe(204);
    // La misma sesión, sin esperar nada: no le queda ningún club, así que la sesión se cierra.
    expect((await as(rita.cookie).get(agenda())).status).toBe(401);
    expect(await ds.getRepository(AdminAudit).countBy({ clubId: club.id, action: 'staff_removed' })).toBe(1);
  });

  it('un email que ya tiene cuenta no se suma desde el panel ni muestra sus datos', async () => {
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const juan = await ds
      .getRepository(User)
      .save({ email: mail('juan'), name: 'Juan', phone: '+5491100000000', passwordHash });
    await ds.getRepository(ClubMember).save({ clubId: other.id, userId: juan.id, role: 'staff' });
    // Una invitación pendiente de otro club: si se sumara, el otro dueño entraría acá con el link que tiene.
    const pending = await invite(
      { name: 'Pendiente Otro', email: mail('pendiente-otro') },
      other,
      cookies['otro-owner'],
    );
    expect(pending.status).toBe(201);

    for (const email of [mail('JUAN'), mail('pendiente-otro'), mail('otro-owner')]) {
      const r = await invite({ name: 'Alguien', email });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('EMAIL_TAKEN');
      expect(JSON.stringify(r.body)).not.toMatch(/Juan|1100000000/);
    }
    expect((await invite({ name: 'Dueño', email: mail('owner') })).body.code).toBe('ALREADY_MEMBER');
  });

  it('link nuevo solo mientras no entró; quitarlo antes de que entre anula el link', async () => {
    const r = await invite({ name: 'Pendiente', email: mail('pendiente') });
    const again = await as(cookies.owner).post(`${members()}/${r.body.member.id}/link`);
    expect(again.status).toBe(201);
    // El link nuevo anula el anterior.
    expect((await http().get(`/auth/password-link/${r.body.link.token}`)).status).toBe(410);

    await as(cookies.owner).delete(`${members()}/${r.body.member.id}`);
    expect((await setPassword(again.body.token)).status).toBe(410);
    // Nunca entró y no le queda ningún club: la cuenta se borra y el email se puede volver a invitar.
    expect(await ds.getRepository(User).existsBy({ email: mail('pendiente') })).toBe(false);
    expect((await invite({ name: 'Pendiente', email: mail('pendiente') })).status).toBe(201);
  });

  it('solo el dueño de ESTE club; a un dueño no se lo quita desde el panel; tope de encargados', async () => {
    expect((await invite({ name: 'Intrusa', email: mail('intrusa') }, club, cookies['otro-owner'])).status).toBe(404);
    const list = await as(cookies.owner).get(members());
    const owner = list.body.find((m: { role: string }) => m.role === 'owner');
    expect((await as(cookies.owner).delete(`${members()}/${owner.id}`)).body.code).toBe('NOT_STAFF');
    expect((await as(cookies['otro-owner']).delete(`${members(other)}/${owner.id}`)).status).toBe(404);
    // Un encargado de ESTE club, tocado desde el otro club: 404 (no existe para ese club).
    const staff = list.body.find((m: { role: string }) => m.role === 'staff');
    expect((await as(cookies['otro-owner']).post(`${members(other)}/${staff.id}/link`)).status).toBe(404);
    expect((await as(cookies['otro-owner']).delete(`${members(other)}/${staff.id}`)).status).toBe(404);

    expect((await invite({ name: 'Juan 2', email: mail('x') })).status).toBe(400);
    expect((await invite({ name: 'Sin Celular', email: mail('x'), phone: '1234' })).body.code).toBe('BAD_PHONE');

    for (let i = 0; i < MAX_STAFF; i++) {
      const user = await ds.getRepository(User).save({ email: mail(`tope${i}`), name: 'Tope' });
      await ds.getRepository(ClubMember).save({ clubId: club.id, userId: user.id, role: 'staff' });
    }
    expect((await invite({ name: 'Once', email: mail('once') })).body.code).toBe('STAFF_LIMIT');
  });
});
