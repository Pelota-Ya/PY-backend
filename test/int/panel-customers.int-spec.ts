/**
 * Jugadores del club en el panel, por HTTP: lista con cientos de jugadores, búsqueda por nombre o celular, números de
 * cada uno (jugados, próximos, faltazos) y su ficha. Un club nunca ve los jugadores de otro.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { Booking, type BookingStatus } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { CustomerOutcome } from '@/customers/customer-outcome.entity';
import { Customer } from '@/customers/customer.entity';
import { User } from '@/users/user.entity';

const PASSWORD = 'una-clave-de-prueba';
const SLUGS = ['test-panel-customers', 'test-panel-customers-otro'];
const DOMAIN = '@test-panel-customers.test';
const HOUR = 3600_000;
const PLAYERS = 300;

describe('Panel: jugadores del club', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  let juan: Customer;
  let stranger: Customer;
  const cookies: Record<string, string> = {};
  const now = Date.now();

  const http = () => request(app.getHttpServer());
  const get = (path: string, who = 'staff') => http().get(path).set('Cookie', cookies[who]);
  const list = (query = '', c: Club = club, who = 'staff') => get(`/clubs/${c.id}/customers${query}`, who);

  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.query(`DELETE FROM users WHERE email LIKE $1`, [`%${DOMAIN}`]);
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
    club = await clubs.save({ name: 'Club Jugadores', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    const court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const [who, c] of [
      ['staff', club],
      ['otro', other],
    ] as const) {
      const user = await ds.getRepository(User).save({ email: `${who}${DOMAIN}`, name: 'Encargado', passwordHash });
      await ds.getRepository(ClubMember).save({ clubId: c.id, userId: user.id, role: 'staff' });
      const r = await http()
        .post('/auth/login')
        .send({ email: `${who}${DOMAIN}`, password: PASSWORD });
      cookies[who] = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
    }

    // Cientos de jugadores, como un club con temporada encima.
    await ds.query(
      `INSERT INTO customers (club_id, name, phone_e164)
       SELECT $1, 'Jugador ' || lpad(g::text, 3, '0'), '+54911600' || lpad(g::text, 5, '0')
       FROM generate_series(1, ${PLAYERS}) g`,
      [club.id],
    );
    const customers = ds.getRepository(Customer);
    juan = await customers.save({ clubId: club.id, name: 'Juan Pérez', phoneE164: '+5491155550001' });
    await customers.save({ clubId: club.id, name: 'Ángel Díaz', phoneE164: '+5491155550002' });
    await customers.save({ clubId: club.id, name: '100% Ruiz', phoneE164: '+5491155550003' });
    stranger = await customers.save({ clubId: other.id, name: 'Juan Ajeno', phoneE164: '+5491155550001' });

    // Juan: 2 jugados, 1 faltazo, 1 cancelado, 2 próximos (uno pendiente); más 1 jugado de una cancha borrada.
    const book = (hoursFromNow: number, status: BookingStatus) =>
      ds.getRepository(Booking).save({
        clubId: club.id,
        courtId: court.id,
        customerId: juan.id,
        startsAt: new Date(now + hoursFromNow * HOUR),
        endsAt: new Date(now + (hoursFromNow + 1) * HOUR),
        kind: 'booking',
        source: 'manual',
        status,
      } as Partial<Booking>);
    await book(-240, 'completed');
    await book(-120, 'completed');
    await book(-72, 'no_show');
    await book(-48, 'cancelled');
    await book(48, 'confirmed');
    await book(24, 'pending_approval');
    await ds.getRepository(CustomerOutcome).save({
      clubId: club.id,
      customerId: juan.id,
      outcome: 'attended',
      startsAt: new Date(now - 500 * HOUR),
      markedAt: null,
      source: 'manual',
    });
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('pagina cientos de jugadores, ordenados por nombre sin tildes', async () => {
    const started = Date.now();
    const first = await list();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(first.status).toBe(200);
    expect(first.body.total).toBe(PLAYERS + 3);
    expect(first.body.items).toHaveLength(50);
    // "100% Ruiz", "Ángel" (como A), "Juan" y después los "Jugador …".
    expect(first.body.items.slice(0, 4).map((c: { name: string }) => c.name)).toEqual([
      '100% Ruiz',
      'Ángel Díaz',
      'Juan Pérez',
      'Jugador 001',
    ]);

    const last = await list(`?limit=100&offset=${PLAYERS}`);
    expect(last.body.items.map((c: { name: string }) => c.name)).toEqual(['Jugador 298', 'Jugador 299', 'Jugador 300']);
    expect((await list('?limit=101')).status).toBe(400);
  });

  it('cuenta jugados (también de canchas borradas), próximos y faltazos', async () => {
    const r = await list('?q=juan');
    expect(r.body.items).toEqual([
      expect.objectContaining({
        id: juan.id,
        name: 'Juan Pérez',
        phone: '+5491155550001',
        played: 3,
        noShows: 1,
        upcoming: 2,
        strikes: 1,
        nextAt: new Date(now + 24 * HOUR).toISOString(),
        lastPlayedAt: new Date(now - 120 * HOUR).toISOString(),
      }),
    ]);
    const nobody = (await list('?q=jugador 001')).body.items[0];
    expect(nobody).toMatchObject({ played: 0, noShows: 0, upcoming: 0, nextAt: null, tier: 'new' });
  });

  it('busca por nombre sin tildes o por celular, completo o en parte', async () => {
    const names = async (q: string) =>
      (await list(`?q=${encodeURIComponent(q)}`)).body.items.map((c: { name: string }) => c.name);
    expect(await names('ANGEL')).toEqual(['Ángel Díaz']);
    expect(await names('pérez')).toEqual(['Juan Pérez']);
    expect(await names('011 15-5555-0001')).toEqual(['Juan Pérez']);
    expect(await names('15 5555-0001')).toEqual(['Juan Pérez']);
    expect(await names('+54 9 11 5555-0002')).toEqual(['Ángel Díaz']);
    expect(await names('5555000')).toEqual(['Juan Pérez', 'Ángel Díaz', '100% Ruiz'].sort(byName));
    // El % se busca tal cual, no como comodín.
    expect(await names('100%')).toEqual(['100% Ruiz']);
    expect(await names('nadie así')).toEqual([]);
  });

  it('la ficha trae los próximos turnos y lo ya pasado', async () => {
    const r = await get(`/clubs/${club.id}/customers/${juan.id}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'Juan Pérez', played: 3, noShows: 1, upcoming: 2 });
    expect(r.body.upcomingBookings.map((b: { status: string }) => b.status)).toEqual(['pending_approval', 'confirmed']);
    expect(r.body.upcomingBookings[0]).toMatchObject({ courtName: 'Cancha 1', source: 'manual' });
    expect(r.body.history.map((b: { status: string }) => b.status)).toEqual([
      'cancelled',
      'no_show',
      'completed',
      'completed',
    ]);
  });

  it('un club nunca ve los jugadores de otro', async () => {
    // El mismo celular en otro club es otro cliente: no aparece acá.
    expect((await list('?q=1155550001')).body.items.map((c: { id: string }) => c.id)).toEqual([juan.id]);
    expect((await get(`/clubs/${club.id}/customers/${stranger.id}`)).status).toBe(404);
    // Un encargado de otro club no entra a esta lista ni a la ficha.
    expect((await list('', club, 'otro')).status).toBe(404);
    expect((await get(`/clubs/${club.id}/customers/${juan.id}`, 'otro')).status).toBe(404);
    const theirs = await list('', other, 'otro');
    expect(theirs.body).toMatchObject({ total: 1, items: [expect.objectContaining({ name: 'Juan Ajeno' })] });
  });
});

const byName = (a: string, b: string) => a.localeCompare(b, 'es');
