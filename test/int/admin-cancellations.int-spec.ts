/**
 * Cancelaciones y faltazos en el admin: por quién canceló, las tardías, los faltazos (también de canchas borradas) y
 * los clientes que llegaron al tope de strikes.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { addLocalDays, instantToLocalDate, localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { CustomerOutcome } from '@/customers/customer-outcome.entity';
import { Customer } from '@/customers/customer.entity';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'soporte@test-faltazos.test';
const SLUGS = ['test-faltazos', 'test-faltazos-bien', 'test-faltazos-contacto'];
const TZ = 'America/Argentina/Buenos_Aires';
const HOUR = 3_600_000;

describe('Cancelaciones y faltazos en el admin', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let good: Club;
  let lead: Club;
  let cookie = '';
  let today = '';
  let slot = 0;
  /** Clientes: Lucas (falta seguido), Ana (falta una vez) y Pedro (bloqueado a mano) del club; uno por cada otro club. */
  const people: Record<string, Customer> = {};

  const http = () => request(app.getHttpServer());
  const admin = (path: string) => http().get(path).set('Cookie', cookie);
  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: EMAIL });
  };

  /** Un turno de una hora hace `daysAgo` días (cada uno en su hora, para no pisarse). */
  async function book(target: Club, daysAgo: number, over: Partial<Booking> = {}) {
    const court = await ds.getRepository(Court).findOneByOrFail({ clubId: target.id });
    const startsAt = localToInstant(addLocalDays(today, -daysAgo), 8 * 60 + 60 * (slot++ % 14), TZ);
    await ds.getRepository(Booking).save({
      clubId: target.id,
      courtId: court.id,
      customerId: target.id === club.id ? people.lucas.id : people[target.id].id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + HOUR),
      kind: 'booking',
      source: 'web',
      price: 30000,
      status: 'completed',
      ...over,
    });
    return startsAt;
  }
  const cancelled = async (by: 'customer' | 'club' | 'system', hoursBefore: number, extra: Partial<Booking> = {}) => {
    const startsAt = await book(club, 3, { status: 'cancelled', cancelledBy: by, ...extra });
    await ds
      .getRepository(Booking)
      .update({ clubId: club.id, startsAt }, { cancelledAt: new Date(startsAt.getTime() - hoursBefore * HOUR) });
  };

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
    const base = { address: '-', city: '-', timezone: TZ, cancellationHours: 3 };
    club = await clubs.save({ ...base, name: 'Club Faltazos', slug: SLUGS[0], lifecycle: 'active' });
    good = await clubs.save({ ...base, name: 'Club Cumplidor', slug: SLUGS[1], lifecycle: 'pilot' });
    lead = await clubs.save({ ...base, name: 'Club Contacto', slug: SLUGS[2], lifecycle: 'lead' });
    for (const c of [club, good, lead]) {
      await ds.getRepository(Court).save({ clubId: c.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    }
    const customers = ds.getRepository(Customer);
    people.lucas = await customers.save({ clubId: club.id, name: 'Lucas Ferreyra', phoneE164: '+5491155550004' });
    people.ana = await customers.save({ clubId: club.id, name: 'Ana Paz', phoneE164: '+5491155550005' });
    people.pedro = await customers.save({
      clubId: club.id,
      name: 'Pedro Ruiz',
      phoneE164: '+5491155550006',
      trustOverride: 'blocked',
    });
    for (const c of [good, lead]) {
      people[c.id] = await customers.save({ clubId: c.id, name: 'Otro Jugador', phoneE164: '+5491155550007' });
    }
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    await ds.getRepository(User).save({ email: EMAIL, name: 'Soporte', passwordHash, platformRole: 'support' });
    cookie = (await adminLogin(http, EMAIL, PASSWORD)).cookie;
    today = instantToLocalDate(new Date(), TZ);

    // 4 jugados y 2 faltazos de Lucas; Ana faltó una vez a un turno de una cancha que después se borró.
    for (let i = 0; i < 4; i++) await book(club, 5);
    await book(club, 6, { status: 'no_show', noShowAt: new Date() });
    await book(club, 8, { status: 'no_show', noShowAt: new Date() });
    await ds.getRepository(CustomerOutcome).save({
      clubId: club.id,
      customerId: people.ana.id,
      outcome: 'no_show',
      startsAt: localToInstant(addLocalDays(today, -4), 21 * 60, TZ),
      markedAt: new Date(),
      source: 'web',
    });
    // Canceló el jugador con 10 h (a tiempo) y con 1 h (tarde); el club con 1 h (tarde); el sistema con 1 h.
    await cancelled('customer', 10);
    await cancelled('customer', 1);
    await cancelled('club', 1);
    await cancelled('system', 1);
    // No cuentan: vencida sin aprobar, pendiente, bloqueo, fuera del período y uno que todavía no empezó.
    await cancelled('system', 2, { cancelReason: 'approval_expired' });
    await book(club, 2, { status: 'pending_approval' });
    await book(club, 2, { status: 'confirmed', kind: 'block', customerId: null });
    await book(club, 40, { status: 'cancelled', cancelledBy: 'customer', cancelledAt: new Date() });
    await book(club, -3, { status: 'cancelled', cancelledBy: 'customer', cancelledAt: new Date() });
    await book(good, 5);
    await book(lead, 5, { status: 'no_show' });
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('por club: quién canceló, las tardías, los faltazos y los que llegaron al tope de strikes', async () => {
    const r = await admin('/admin/stats/cancellations');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ period: 'last_4_weeks', strikesToBlock: 2 });
    const item = r.body.clubs.find((c: { id: string }) => c.id === club.id);
    expect(item).toMatchObject({
      cancellationHours: 3,
      taken: 10,
      cancelled: 4,
      byCustomer: 2,
      byClub: 1,
      bySystem: 1,
      cancelledShare: 0.4,
      late: 2,
      played: 4,
      noShows: 3,
      lostIncome: 60000,
      repeatNoShowCustomers: 1,
      blockedCustomers: 1,
    });
    expect(item.noShowShare).toBeCloseTo(3 / 7);
  });

  it('solo pilotos y activos; primero el que más turnos perdió', async () => {
    const r = await admin('/admin/stats/cancellations');
    const ids: string[] = r.body.clubs.map((c: { id: string }) => c.id);
    expect(ids).not.toContain(lead.id);
    expect(ids.indexOf(club.id)).toBeLessThan(ids.indexOf(good.id));
    const calm = r.body.clubs.find((c: { id: string }) => c.id === good.id);
    expect(calm).toMatchObject({ taken: 1, cancelled: 0, cancelledShare: 0, noShows: 0, noShowShare: 0 });
  });

  it('no manda datos personales de los jugadores', async () => {
    const body = JSON.stringify((await admin('/admin/stats/cancellations')).body);
    for (const secret of ['Lucas', 'Ana', 'Pedro', 'Otro Jugador', '+549']) expect(body).not.toContain(secret);
  });

  it('sin sesión del equipo no entra; un período inválido da error', async () => {
    expect((await http().get('/admin/stats/cancellations')).status).toBe(401);
    expect((await admin('/admin/stats/cancellations?period=siempre')).status).toBe(400);
  });
});
