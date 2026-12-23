/** "Mis turnos": guardar, ver y cancelar turnos desde la cuenta del jugador, sin llegar a los de otra persona. */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { Booking } from '@/bookings/booking.entity';
import { PublicBookingsService } from '@/bookings/public-bookings.service';
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { addLocalDays, instantToLocalDate, localToInstant } from '@/availability/core/local-time';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { GoogleTokenService } from '@/public/player/google-token.service';
import { cookieOf } from './admin-login';

const TZ = 'America/Argentina/Buenos_Aires';
const DOMAIN = '@test-player-bookings.test';
const SLUGS = ['test-mis-turnos-a', 'test-mis-turnos-b'];
const PASSWORD = 'una-clave-de-prueba';

describe('Mis turnos', () => {
  let app: INestApplication;
  let ds: DataSource;
  const clubs: Club[] = [];
  const courts: Court[] = [];
  let hour = 9;

  const http = () => request(app.getHttpServer());
  const enter = async (who: string, action = 'register') => {
    const body = { email: `${who}${DOMAIN}`, password: PASSWORD, ...(action === 'register' && { name: 'Ana' }) };
    return cookieOf(await http().post(`/public/player/${action}`).send(body), 'py_player_session');
  };
  const post = (path: string, cookie: string, body: object) =>
    http().post(`/public/player/${path}`).set('Cookie', cookie).send(body);
  const list = async (cookie: string) =>
    (await http().get('/public/player/bookings').set('Cookie', cookie)).body.bookings as { id: string }[];
  /** Cada reserva va en una hora y con un celular distintos: no se pisan ni llegan al tope por cliente. */
  const book = (i = 0) => {
    hour += 1;
    const day = addLocalDays(instantToLocalDate(new Date(), TZ), 2);
    return app.get(PublicBookingsService).create(clubs[i], {
      courtId: courts[i].id,
      startsAt: localToInstant(day, hour * 60, TZ),
      name: 'Ana Pérez',
      phone: `29235551${hour}`,
    });
  };
  const clean = async () => {
    await ds.query(`DELETE FROM clubs WHERE slug = ANY($1)`, [SLUGS]);
    await ds.query(`DELETE FROM players WHERE email LIKE $1`, [`%${DOMAIN}`]);
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: () => ({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 }) })
      .overrideProvider(GoogleTokenService)
      .useValue({ verify: () => Promise.resolve({ sub: 'g-mis-turnos', email: `duena${DOMAIN}`, name: 'Dueña' }) })
      .compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    await clean();
    for (const slug of SLUGS) {
      const club = await ds.getRepository(Club).save({ name: slug, slug, address: '-', city: '-', lifecycle: 'pilot' });
      const court = await ds
        .getRepository(Court)
        .save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });
      await ds.getRepository(PriceRule).save(
        [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
          courtId: court.id,
          dayOfWeek,
          startMinute: 8 * 60,
          endMinute: 0,
          price: 10000,
        })),
      );
      clubs.push(await ds.getRepository(Club).findOneByOrFail({ id: club.id }));
      courts.push(court);
    }
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('guarda turnos de dos clubes, los ve desde otro celular y cancela uno', async () => {
    const phone = await enter('ana');
    const a = await book(0);
    const b = await book(1);
    for (const { manageToken } of [a, b, a]) {
      expect((await post('bookings', phone, { manageToken })).status).toBe(200);
    }

    const other = await enter('ana', 'login');
    const mine = await list(other);
    expect(mine.map((x) => x.id)).toEqual([b.booking.id, a.booking.id]);
    expect(mine[0]).toMatchObject({ status: 'confirmed', club: { slug: SLUGS[1] } });
    expect(JSON.stringify(mine)).not.toMatch(/playerId|customerId|manageToken/i);

    const cancelled = await post('cancel-booking', other, { bookingId: a.booking.id });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.booking).toMatchObject({ id: a.booking.id, status: 'cancelled' });
    expect(await list(phone)).toHaveLength(2); // cancelar no borra
    expect((await post('cancel-booking', other, { bookingId: a.booking.id })).body.code).toBe('NOT_ACTIVE');
  });

  it('no deja ver, cancelar ni quedarse con un turno de otra cuenta', async () => {
    const owner = await enter('lucas');
    const stranger = await enter('otro');
    const { booking, manageToken } = await book();
    await post('bookings', owner, { manageToken });

    expect(await list(stranger)).toEqual([]);
    expect((await post('cancel-booking', stranger, { bookingId: booking.id })).status).toBe(404);
    expect((await post('bookings', stranger, { manageToken })).status).toBe(404);
    expect(await list(owner)).toHaveLength(1);
  });

  it('no suma un turno con un link viejo: solo quien acaba de reservar', async () => {
    const cookie = await enter('viejo');
    const { booking, manageToken } = await book();
    await ds.query(`UPDATE bookings SET created_at = now() - interval '31 minutes' WHERE id = $1`, [booking.id]);
    expect((await post('bookings', cookie, { manageToken })).status).toBe(404);
    expect(await list(cookie)).toEqual([]);
  });

  it('pide sesión y rechaza datos con otra forma', async () => {
    const bad = 'py_player_session=x';
    expect((await http().get('/public/player/bookings')).status).toBe(401);
    expect((await post('bookings', bad, { manageToken: 'a'.repeat(43) })).status).toBe(401);
    expect((await post('cancel-booking', bad, { bookingId: clubs[0].id })).status).toBe(401);

    const cookie = await enter('forma');
    expect((await post('bookings', cookie, { manageToken: 'corto' })).status).toBe(400);
    expect((await post('bookings', cookie, { manageToken: 'a'.repeat(43) })).status).toBe(404);
    expect((await post('cancel-booking', cookie, { bookingId: '1' })).status).toBe(400);
  });

  it('respeta el plazo de cancelación del club', async () => {
    const cookie = await enter('tarde');
    const { booking, manageToken } = await book();
    await post('bookings', cookie, { manageToken });
    await ds.getRepository(Club).update(clubs[0].id, { cancellationHours: 24 * 7 });
    const res = await post('cancel-booking', cookie, { bookingId: booking.id });
    await ds.getRepository(Club).update(clubs[0].id, { cancellationHours: clubs[0].cancellationHours });
    expect([res.status, res.body.code]).toEqual([422, 'TOO_LATE_TO_CANCEL']);
  });

  it('si Google le pasa la cuenta a su dueña, no hereda los turnos de quien la había creado', async () => {
    const before = await enter('duena');
    const { booking, manageToken } = await book();
    await post('bookings', before, { manageToken });

    const google = () =>
      http().post('/public/player/google').send({ credential: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.ZmlybWE' });
    const after = cookieOf(await google(), 'py_player_session');
    expect(await list(after)).toEqual([]);
    expect((await ds.getRepository(Booking).findOneByOrFail({ id: booking.id })).status).toBe('confirmed');

    // Las entradas siguientes no sueltan nada.
    await post('bookings', after, { manageToken });
    await google();
    expect(await list(after)).toHaveLength(1);
  });
});
