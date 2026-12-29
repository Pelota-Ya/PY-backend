/**
 * "¿Cambió algo?" del panel: la versión cambia con todo lo que se ve en pantalla, y si no cambió nada responde 304.
 */
import 'dotenv/config';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ClubVersionService } from '@/clubs/club-version.service';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { User } from '@/users/user.entity';

const PASSWORD = 'una-clave-de-prueba';
const SLUGS = ['test-version', 'test-version-otro'];
const EMAIL = 'owner@test-version.test';
const HOUR = 3600_000;
const NOW = new Date('2026-12-02T21:05:00-03:00');

describe('Versión del club', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  let court: Court;
  let customer: Customer;
  let member: ClubMember;
  let booking: Booking;
  let cookie = '';

  const url = (c: Club) => `/clubs/${c.id}/version`;
  const get = (c = club) => request(app.getHttpServer()).get(url(c)).set('Cookie', cookie);
  /** Con la hora fija: acá se prueban los cambios en los datos. */
  const version = () => app.get(ClubVersionService).of(member, NOW);
  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: EMAIL });
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    await clean();
    const clubs = ds.getRepository(Club);
    club = await clubs.save({ name: 'Club Versión', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });
    customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Ana Gómez', phoneE164: '+5491161009998' } as Customer);
    const startsAt = new Date(NOW.getTime() + 24 * HOUR);
    booking = await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + HOUR),
      source: 'web',
      customerId: customer.id,
      submittedName: 'Ana Gómez',
    } as Booking);
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const user = await ds.getRepository(User).save({ email: EMAIL, name: 'owner', passwordHash });
    member = await ds.getRepository(ClubMember).save({ clubId: club.id, userId: user.id, role: 'owner' });
    const r = await request(app.getHttpServer()).post('/auth/login').send({ email: EMAIL, password: PASSWORD });
    cookie = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('sin cambios responde 304 y sin cuerpo', async () => {
    const first = await get().expect(200);
    const again = await get().set('If-None-Match', first.headers.etag);
    // En el segundo exacto de un cuarto de hora la versión cambia sola: se compara con lo que vuelve ahora.
    const etag = (await get()).headers.etag;
    if (etag === first.headers.etag) {
      expect(again.status).toBe(304);
      expect(again.text).toBe('');
    }
    await ds.query(`UPDATE bookings SET status = status WHERE id = $1`, [booking.id]);
    await get().set('If-None-Match', first.headers.etag).expect(200);
  });

  it('un club ajeno da 404', () => get(other).expect(404));

  it.each<[string, () => Promise<unknown>]>([
    ['una reserva', () => ds.query(`UPDATE bookings SET status = 'cancelled' WHERE id = $1`, [booking.id])],
    [
      'un pago',
      () =>
        ds.query(`INSERT INTO payments (booking_id, amount, method, players) VALUES ($1, 1000, 'cash', 1)`, [
          booking.id,
        ]),
    ],
    ['un pago borrado', () => ds.query(`DELETE FROM payments WHERE booking_id = $1`, [booking.id])],
    [
      'un precio',
      () =>
        ds.query(
          `INSERT INTO price_rules (court_id, day_of_week, start_minute, end_minute, price) VALUES ($1, 1, 600, 660, 1000)`,
          [court.id],
        ),
    ],
    [
      'una notificación quitada',
      () => ds.query(`INSERT INTO notification_dismissals (member_id, key) VALUES ($1, 'x')`, [member.id]),
    ],
    ['un cliente', () => ds.query(`UPDATE customers SET name = 'Ana' WHERE id = $1`, [customer.id])],
    ['una cancha', () => ds.query(`UPDATE courts SET name = 'Uno' WHERE id = $1`, [court.id])],
    ['el club', () => ds.query(`UPDATE clubs SET burst_ack_at = now() WHERE id = $1`, [club.id])],
  ])('cambia con %s', async (_, change) => {
    const before = await version();
    expect(await version()).toBe(before);
    await change();
    expect(await version()).not.toBe(before);
  });

  it('todas las tablas que ve el panel avisan', async () => {
    const rows = await ds.query<{ table: string }[]>(
      `SELECT tgrelid::regclass::text AS "table" FROM pg_trigger WHERE tgname LIKE '%_bump_club_version' ORDER BY 1`,
    );
    expect(rows.map((r) => r.table)).toEqual([
      'bookings',
      'clubs',
      'courts',
      'customers',
      'notification_dismissals',
      'payments',
      'price_rules',
      'recurring_bookings',
      'recurring_conflicts',
    ]);
  });

  it('no cambia con lo de otro club ni con el último ingreso de una persona', async () => {
    const before = await version();
    await ds.query(`UPDATE clubs SET name = 'Otro 2' WHERE id = $1`, [other.id]);
    await ds.query(`UPDATE club_members SET last_active_at = now() WHERE id = $1`, [member.id]);
    expect(await version()).toBe(before);
  });

  it('cambia al pasar el cuarto de hora y al ver la campana en otro dispositivo', async () => {
    const versions = app.get(ClubVersionService);
    const before = await version();
    expect(await versions.of(member, new Date('2026-12-02T21:14:59-03:00'))).toBe(before);
    expect(await versions.of(member, new Date('2026-12-02T21:15:00-03:00'))).not.toBe(before);
    expect(await versions.of({ ...member, notificationsSeenAt: NOW }, NOW)).not.toBe(before);
  });

  it('un club con datos se puede borrar', async () => {
    await ds.getRepository(Club).delete({ id: club.id });
    expect(await ds.query(`SELECT 1 FROM club_versions WHERE club_id = $1`, [club.id])).toEqual([]);
  });
});
