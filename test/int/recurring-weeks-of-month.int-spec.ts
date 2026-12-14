/**
 * Turnos fijos que van solo algunas semanas del mes ("el 1º y el 2º lunes"), por HTTP: el alta agenda solo esas
 * fechas, editar las semanas reagenda, y no se aceptan semanas inválidas. Las fechas son relativas a hoy.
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
import { addLocalDays, instantToLocalDate, localDayOfWeek } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { weekOfMonth } from '@/recurring-bookings/occurrences';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'staff@test-recurring-weeks.test';
const SLUG = 'test-recurring-weeks';

type Upcoming = { startsAt: string; status: string };

describe('Panel: turnos fijos de algunas semanas del mes', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let court: Court;
  let cookie: string;
  // Pasado mañana: ninguna fecha del test cae en el pasado.
  const first = addLocalDays(instantToLocalDate(new Date(), TZ), 2);
  const dow = localDayOfWeek(first, TZ);
  let phoneSeq = 1000;

  const http = () => request(app.getHttpServer());
  const base = () => `/clubs/${club.id}/recurring-bookings`;
  const create = (extra: object) =>
    http()
      .post(base())
      .set('Cookie', cookie)
      .send({
        id: randomUUID(),
        courtId: court.id,
        dayOfWeek: dow,
        startMinute: 21 * 60,
        customerName: 'Los del laburo',
        customerPhone: `11 5556-${phoneSeq++}`,
        startsOn: first,
        ...extra,
      });
  const weeksOf = (upcoming: Upcoming[], status = 'booked') =>
    upcoming.filter((u) => u.status === status).map((u) => weekOfMonth(instantToLocalDate(new Date(u.startsAt), TZ)));

  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    await ds.getRepository(User).delete({ email: In([EMAIL]) });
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

    club = await ds
      .getRepository(Club)
      .save({ name: 'Club Semanas', slug: SLUG, address: '-', city: '-', lifecycle: 'pilot' });
    court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });
    await ds.getRepository(PriceRule).save(
      [0, 1, 2, 3, 4, 5, 6].map((d) => ({
        courtId: court.id,
        dayOfWeek: d,
        startMinute: 9 * 60,
        endMinute: 0,
        price: 30000,
      })),
    );

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const user = await ds.getRepository(User).save({ email: EMAIL, name: 'staff', passwordHash });
    await ds.getRepository(ClubMember).save({ clubId: club.id, userId: user.id, role: 'staff' });
    const r = await http().post('/auth/login').send({ email: EMAIL, password: PASSWORD });
    cookie = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('sin elegir semanas, va todas las semanas', async () => {
    const r = await create({ startMinute: 10 * 60 });
    expect(r.status).toBe(201);
    expect(r.body.weeksOfMonth).toEqual([1, 2, 3, 4, 5]);
    expect(weeksOf(r.body.upcoming)).toHaveLength(4);
  });

  it('"1º y 2º" agenda solo esas fechas, y pasarlo a "3º, 4º y 5º" las cambia', async () => {
    const r = await create({ weeksOfMonth: [2, 1, 2] });
    expect(r.status).toBe(201);
    expect(r.body.weeksOfMonth).toEqual([1, 2]);
    const booked = weeksOf(r.body.upcoming);
    // En 4 semanas seguidas siempre cae al menos un 1º de mes.
    expect(booked.length).toBeGreaterThan(0);
    expect(booked.every((w) => w === 1 || w === 2)).toBe(true);

    const edited = await http()
      .patch(`${base()}/${r.body.id}`)
      .set('Cookie', cookie)
      .send({ weeksOfMonth: [3, 4, 5] });
    expect(edited.status).toBe(200);
    expect(edited.body.cancelledCount).toBe(booked.length);
    expect(edited.body.recurringBooking.weeksOfMonth).toEqual([3, 4, 5]);
    expect(weeksOf(edited.body.recurringBooking.upcoming).every((w) => w >= 3)).toBe(true);
  });

  it('sacar una semana no le cambia el precio a las fechas que se conservan (el precio queda congelado)', async () => {
    const r = await create({ startMinute: 14 * 60 });
    expect(r.status).toBe(201);
    const kept = (await ds.getRepository(Booking).findBy({ recurringBookingId: r.body.id })).filter(
      (b) => weekOfMonth(instantToLocalDate(b.startsAt, TZ)) !== 5,
    );
    expect(kept.every((b) => b.price === 30000)).toBe(true);
    await ds.getRepository(PriceRule).update({ courtId: court.id }, { price: 45000 });
    try {
      const edited = await http()
        .patch(`${base()}/${r.body.id}`)
        .set('Cookie', cookie)
        .send({ weeksOfMonth: [1, 2, 3, 4] });
      expect(edited.status).toBe(200);
      const after = await ds.getRepository(Booking).findBy({ id: In(kept.map((b) => b.id)) });
      expect(after.map((b) => [b.status, b.price])).toEqual(kept.map(() => ['confirmed', 30000]));
    } finally {
      await ds.getRepository(PriceRule).update({ courtId: court.id }, { price: 30000 });
    }
  });

  it('no pisa a otro turno fijo del mismo horario si van en semanas distintas', async () => {
    const a = await create({ startMinute: 18 * 60, weeksOfMonth: [1, 2] });
    const b = await create({ startMinute: 18 * 60, weeksOfMonth: [3, 4, 5] });
    expect([a.status, b.status]).toEqual([201, 201]);
    const clash = await create({ startMinute: 18 * 60 });
    expect(clash.status).toBe(409);
  });

  it.each([[[]], [[0]], [[6]], [[1, 2, 3, 4, 5, 1]], ['1']])('rechaza semanas inválidas: %j', async (weeksOfMonth) => {
    const r = await create({ startMinute: 12 * 60, weeksOfMonth });
    expect(r.status).toBe(400);
    expect(r.body.message).toContain('Elegí al menos una semana del mes');
  });
});
