/**
 * Personas que reservaron, en el admin: se juntan por celular entre clubes, con todos sus turnos (también los
 * cancelados), filtro por club, y sin celulares completos en la lista.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In, Like } from 'typeorm';
import { AppModule } from '@/app.module';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { CustomerOutcome } from '@/customers/customer-outcome.entity';
import { Customer } from '@/customers/customer.entity';
import { Player } from '@/public/player/player.entity';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const DOMAIN = '@test-admin-players.test';
const SLUGS = ['test-admin-players-a', 'test-admin-players-b'];
const PHONE = '+5491155667701';
const HOUR = 3_600_000;

describe('Personas que reservaron, en el admin', () => {
  let app: INestApplication;
  let ds: DataSource;
  let a: Club;
  let b: Club;
  let inA: Customer;
  let inB: Customer;
  let ana: Customer;
  let silent: Customer;
  let slot = 0;
  const cookies: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const get = (path: string, who = 'support') => http().get(path).set('Cookie', cookies[who]);
  const list = (query: string) => get(`/admin/players?${query}`);

  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: Like(`%${DOMAIN}`) });
    await ds.getRepository(Player).delete({ email: Like(`%${DOMAIN}`) });
  };

  /** Un turno de una hora, cada uno en la suya; `future`, para adelante. */
  async function book(who: Customer, over: Partial<Booking> = {}, future = false) {
    const court = await ds.getRepository(Court).findOneByOrFail({ clubId: who.clubId });
    slot += 2;
    const startsAt = new Date(Math.floor(Date.now() / HOUR) * HOUR + (future ? slot : -slot) * HOUR);
    await ds.getRepository(Booking).save({
      clubId: who.clubId,
      courtId: court.id,
      customerId: who.id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + HOUR),
      kind: 'booking',
      source: 'web',
      price: 1000,
      status: 'completed',
      ...over,
    });
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    await clean();

    const clubs = ds.getRepository(Club);
    a = await clubs.save({ name: 'Club Personas A', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'active' });
    b = await clubs.save({ name: 'Club Personas B', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    for (const c of [a, b])
      await ds.getRepository(Court).save({ clubId: c.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });

    const customers = ds.getRepository(Customer);
    inA = await customers.save({ clubId: a.id, name: 'Zoilo Peñaloza', phoneE164: PHONE });
    inB = await customers.save({ clubId: b.id, name: 'Zoilito', phoneE164: PHONE });
    ana = await customers.save({ clubId: a.id, name: 'Zoila Única', phoneE164: '+5491155667702' });
    silent = await customers.save({ clubId: a.id, name: 'Zoilo Sin Turnos', phoneE164: '+5491155667703' });
    const player = await ds.getRepository(Player).save({ email: `zoilo${DOMAIN}`, name: 'Zoilo', phoneE164: PHONE });

    // Club A: 1 jugado, 1 confirmado que ya pasó, 1 faltazo, 1 próximo, 3 cancelados (1 por él) y 1 jugado de una
    // cancha borrada = 8.
    await book(inA, { playerId: player.id });
    await book(inA, { status: 'confirmed', source: 'manual' });
    await book(inA, { status: 'no_show', noShowAt: new Date() });
    await book(inA, { status: 'confirmed', source: 'manual' }, true);
    for (const cancelledBy of ['customer', 'club', 'system'] as const)
      await book(inA, { status: 'cancelled', cancelledBy, cancelledAt: new Date() });
    await ds.getRepository(CustomerOutcome).save({
      clubId: a.id,
      customerId: inA.id,
      outcome: 'attended',
      startsAt: new Date(Date.now() - 100 * 24 * HOUR),
      source: 'web',
    });
    // Club B: 1 jugado y 1 pendiente de aprobar. Un bloqueo no cuenta.
    await book(inB);
    await book(inB, { status: 'pending_approval' }, true);
    await book(inB, { kind: 'block', status: 'confirmed', customerId: null });
    await book(ana);

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const role of ['support', 'sales'] as const) {
      const email = `${role}${DOMAIN}`;
      await ds.getRepository(User).save({ email, name: role, passwordHash, platformRole: role });
      cookies[role] = (await adminLogin(http, email, PASSWORD)).cookie;
    }
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('junta a la misma persona de dos clubes y cuenta también los cancelados', async () => {
    const r = await list('q=zoil');
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(2);
    expect(r.body.items[0]).toMatchObject({
      phoneEnding: '7701',
      clubsCount: 2,
      hasAccount: true,
      total: 10,
      played: 4,
      upcoming: 2,
      noShows: 1,
      cancelled: 3,
      cancelledByPlayer: 1,
    });
    expect(r.body.items[1]).toMatchObject({ name: 'Zoila Única', total: 1, hasAccount: false });
  });

  it('con un club, cuenta solo los turnos de ese club', async () => {
    const r = await list(`q=zoil&clubId=${b.id}`);
    expect(r.body.total).toBe(1);
    expect(r.body.items[0]).toMatchObject({ name: 'Zoilito', clubsCount: 1, total: 2, played: 1, cancelled: 0 });
    expect(r.body.clubs).toEqual(expect.arrayContaining([{ id: a.id, name: a.name }]));
  });

  it('busca por celular y por el nombre de cualquiera de sus clubes, sin tildes', async () => {
    for (const q of ['11 5566-7701', '55667701', 'penaloza', 'zoilito']) {
      const r = await list(`q=${encodeURIComponent(q)}`);
      expect(r.body.items).toHaveLength(1);
      expect(r.body.items[0].total).toBe(10);
    }
  });

  it('ordena por cada criterio y una página de más viene vacía con el total', async () => {
    for (const sort of ['bookings', 'cancelled', 'noShows', 'recent'])
      expect((await list(`q=zoil&sort=${sort}`)).status).toBe(200);
    const byCancelled = await list('q=zoil&sort=cancelled');
    expect(byCancelled.body.items.map((i: { cancelled: number }) => i.cancelled)).toEqual([3, 0]);
    expect((await list('q=zoil&page=5')).body).toMatchObject({ items: [], total: 2 });
  });

  it('la lista no manda celulares completos ni emails', async () => {
    const body = JSON.stringify((await list('q=zoil')).body);
    for (const secret of ['+549', '55667701', DOMAIN]) expect(body).not.toContain(secret);
  });

  it('la ficha es la misma desde cualquiera de sus clubes', async () => {
    for (const id of [inA.id, inB.id]) {
      const r = await get(`/admin/players/${id}`);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        id,
        phone: PHONE,
        total: 10,
        cancelled: 3,
        accounts: [{ name: 'Zoilo', email: `zoilo${DOMAIN}` }],
        clubs: [
          { id: a.id, customerName: 'Zoilo Peñaloza', total: 8, cancelled: 3 },
          { id: b.id, customerName: 'Zoilito', total: 2, cancelled: 0 },
        ],
      });
      expect(r.body.bookings).toHaveLength(9);
      const starts = r.body.bookings.map((x: { startsAt: string }) => x.startsAt);
      expect(starts).toEqual([...starts].sort().reverse());
    }
  });

  it('quien no reservó nunca no aparece', async () => {
    expect((await list('q=55667703')).body.total).toBe(0);
    expect((await get(`/admin/players/${silent.id}`)).status).toBe(404);
  });

  it('sin sesión 401, ventas 403 y parámetros inválidos 400', async () => {
    expect((await http().get('/admin/players')).status).toBe(401);
    for (const path of ['/admin/players', `/admin/players/${ana.id}`])
      expect((await get(path, 'sales')).status).toBe(403);
    for (const q of ['sort=phone', 'clubId=x', 'page=0']) expect((await list(q)).status).toBe(400);
  });
});
