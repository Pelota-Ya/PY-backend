/**
 * Tendencia semanal del Inicio del admin: turnos jugados por semana y por origen, de todos los clubes o de uno.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { addLocalDays, instantToLocalDate, localToInstant } from '@/availability/core/local-time';
import { Booking, type BookingKind, type BookingSource, type BookingStatus } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { mondayOf, TEAM_TIMEZONE } from '@/stats/core/weeks';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'soporte@test-semanal.test';
const SLUGS = ['test-semanal', 'test-semanal-otro'];
const TZ = 'America/Argentina/Buenos_Aires';

type Week = { week: string; web: number; manual: number; recurring: number };

describe('Tendencia semanal del admin', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  let cookie = '';
  /** Lunes de la semana actual, en hora argentina. */
  let monday = '';

  const http = () => request(app.getHttpServer());
  const admin = (path: string) => http().get(path).set('Cookie', cookie);
  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: EMAIL });
  };

  /** Un turno de una hora que empieza ese día local, a esa hora (en minutos desde las 00:00). */
  async function book(
    target: Club,
    day: string,
    minute: number,
    source: BookingSource,
    status: BookingStatus = 'confirmed',
    kind: BookingKind = 'booking',
  ) {
    const court = await ds.getRepository(Court).findOneByOrFail({ clubId: target.id });
    const customer = await ds.getRepository(Customer).findOneByOrFail({ clubId: target.id });
    const startsAt = localToInstant(day, minute, TZ);
    await ds.getRepository(Booking).save({
      clubId: target.id,
      courtId: court.id,
      customerId: kind === 'block' ? null : customer.id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 3_600_000),
      kind,
      status,
      source,
      price: 30000,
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
    club = await clubs.save({ name: 'Club Semanal', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro Semanal', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    for (const c of [club, other]) {
      await ds.getRepository(Court).save({ clubId: c.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
      await ds.getRepository(Customer).save({ clubId: c.id, name: 'Lucas Ferreyra', phoneE164: '+5491155550004' });
    }
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    await ds.getRepository(User).save({ email: EMAIL, name: 'Soporte', passwordHash, platformRole: 'support' });
    cookie = (await adminLogin(http, EMAIL, PASSWORD)).cookie;
    monday = mondayOf(instantToLocalDate(new Date(), TEAM_TIMEZONE));

    const lastWeek = addLocalDays(monday, -7);
    await book(club, addLocalDays(lastWeek, 2), 21 * 60, 'web');
    // Domingo 23:30 en el club: en UTC ya es lunes, pero el turno es de esa semana.
    await book(club, addLocalDays(monday, -1), 23 * 60 + 30, 'web');
    await book(club, addLocalDays(lastWeek, 3), 20 * 60, 'manual', 'completed');
    await book(club, addLocalDays(lastWeek, -5), 20 * 60, 'recurring', 'no_show');
    // No cuentan: cancelado, pendiente de aprobación, bloqueo, fuera de las 12 semanas y uno que no empezó.
    await book(club, addLocalDays(lastWeek, 1), 18 * 60, 'web', 'cancelled');
    await book(club, addLocalDays(lastWeek, 1), 19 * 60, 'web', 'pending_approval');
    await book(club, addLocalDays(lastWeek, 4), 18 * 60, 'manual', 'confirmed', 'block');
    await book(club, addLocalDays(monday, -12 * 7), 21 * 60, 'web');
    await book(club, addLocalDays(monday, 14), 21 * 60, 'web');
    await book(other, addLocalDays(lastWeek, 2), 21 * 60, 'web');
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('un club: 12 semanas de lunes, por origen y por la hora local del turno', async () => {
    const r = await admin(`/admin/stats/weekly?clubId=${club.id}`);
    expect(r.status).toBe(200);
    expect(r.body.club).toEqual({ id: club.id, name: 'Club Semanal' });
    const weeks: Week[] = r.body.weeks;
    expect(weeks).toHaveLength(12);
    expect(weeks[0].week).toBe(addLocalDays(monday, -11 * 7));
    expect(weeks.at(-1)).toEqual({ week: monday, web: 0, manual: 0, recurring: 0 });
    expect(weeks.at(-2)).toEqual({ week: addLocalDays(monday, -7), web: 2, manual: 1, recurring: 0 });
    expect(weeks.at(-3)).toEqual({ week: addLocalDays(monday, -14), web: 0, manual: 0, recurring: 1 });
    expect(weeks.slice(0, -3).every((w) => w.web + w.manual + w.recurring === 0)).toBe(true);
  });

  it('sin club suma todos', async () => {
    const lastWeek = async () => {
      const r = await admin('/admin/stats/weekly');
      expect(r.status).toBe(200);
      expect(r.body.club).toBeNull();
      return (r.body.weeks as Week[]).at(-2)!;
    };
    // La base local puede tener turnos de otros clubes: se mide la diferencia con y sin los de este test.
    const withTest = await lastWeek();
    await ds.getRepository(Booking).delete({ clubId: In([club.id, other.id]) });
    const without = await lastWeek();
    expect(withTest.web - without.web).toBe(3);
    expect(withTest.manual - without.manual).toBe(1);
  });

  it('sin sesión del equipo no entra; un club inválido o inexistente da error', async () => {
    expect((await http().get('/admin/stats/weekly')).status).toBe(401);
    expect((await admin('/admin/stats/weekly?clubId=nada')).status).toBe(400);
    expect((await admin(`/admin/stats/weekly?clubId=${randomUUID()}`)).status).toBe(404);
  });
});
