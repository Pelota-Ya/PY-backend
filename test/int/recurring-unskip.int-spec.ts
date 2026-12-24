/**
 * Volver a agendar una fecha salteada de un turno fijo (deshacer "saltear"), por HTTP: cercana o lejana, choque con
 * algo que ocupó el hueco, y fechas que no se pueden reactivar. Las fechas son relativas a hoy.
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
import { addLocalDays, instantToLocalDate, localDayOfWeek, localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'staff@test-recurring-unskip.test';
const SLUGS = ['test-recurring-unskip', 'test-recurring-unskip-otro'];
const h = (hours: number) => hours * 60;

type Upcoming = { date: string; startsAt: string; status: string; courtBlocked: boolean };

describe('Panel: volver a agendar una fecha salteada', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let court: Court;
  let otherRuleId: string;
  let cookie: string;
  let userId: string;
  // Primera fecha: pasado mañana, para que ninguna fecha del test caiga en el pasado.
  const first = addLocalDays(instantToLocalDate(new Date(), TZ), 2);
  const week2 = addLocalDays(first, 7);
  const dow = localDayOfWeek(first, TZ);
  let phoneSeq = 1000;

  const http = () => request(app.getHttpServer());
  const base = () => `/clubs/${club.id}/recurring-bookings`;
  const post = (path: string, body: object = {}) => http().post(`${base()}/${path}`).set('Cookie', cookie).send(body);
  const create = async (startMinute: number, dayOfWeek = dow) => {
    const r = await http()
      .post(base())
      .set('Cookie', cookie)
      .send({
        id: randomUUID(),
        courtId: court.id,
        dayOfWeek,
        startMinute,
        customerName: 'Los del laburo',
        customerPhone: `11 5555-${phoneSeq++}`,
      });
    expect(r.status).toBe(201);
    return r.body as { id: string };
  };
  const statusAt = (upcoming: Upcoming[], date: string, minute: number) =>
    upcoming.find((u) => u.startsAt === localToInstant(date, minute, TZ).toISOString())?.status;

  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: EMAIL });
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
    club = await clubs.save({ name: 'Club Deshacer', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });
    await ds.getRepository(PriceRule).save(
      [0, 1, 2, 3, 4, 5, 6].map((d) => ({
        courtId: court.id,
        dayOfWeek: d,
        startMinute: h(9),
        endMinute: 0,
        price: 30000,
      })),
    );

    const other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    const otherCourt = await ds
      .getRepository(Court)
      .save({ clubId: other.id, name: 'Ajena', sportCode: 'padel', slotMinutes: 60 });
    const otherCustomer = await ds
      .getRepository(Customer)
      .save({ clubId: other.id, name: 'Ajeno', phoneE164: '+5491100000000' });
    otherRuleId = (
      await ds.getRepository(RecurringBooking).save({
        clubId: other.id,
        courtId: otherCourt.id,
        customerId: otherCustomer.id,
        dayOfWeek: dow,
        startMinute: h(20),
        durationMinutes: 60,
        startsOn: first,
      })
    ).id;

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const user = await ds.getRepository(User).save({ email: EMAIL, name: 'staff', passwordHash });
    userId = user.id;
    await ds.getRepository(ClubMember).save({ clubId: club.id, userId: user.id, role: 'staff' });
    const r = await http().post('/auth/login').send({ email: EMAIL, password: PASSWORD });
    cookie = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('una fecha agendada que se salteó vuelve a quedar agendada, con su código y el precio de la franja', async () => {
    const rule = await create(h(21));
    expect((await post(`${rule.id}/skip`, { date: week2 })).status).toBe(201);
    expect(await ds.getRepository(Booking).countBy({ recurringBookingId: rule.id, cancelledByUserId: userId })).toBe(1);

    const r = await post(`${rule.id}/unskip`, { date: week2 });
    expect(r.status).toBe(201);
    expect(statusAt(r.body.upcoming as Upcoming[], week2, h(21))).toBe('booked');
    const b = await ds
      .getRepository(Booking)
      .findOneByOrFail({ recurringBookingId: rule.id, startsAt: localToInstant(week2, h(21), TZ) });
    expect(b).toMatchObject({
      status: 'confirmed',
      cancelledAt: null,
      cancelledBy: null,
      cancelledByUserId: null,
      price: 30000,
    });
    expect(b.code).toMatch(/^[A-Z]+-[A-Z0-9]+$/);
  });

  it('una fecha lejana (todavía sin agendar) que se salteó vuelve a quedar agendada', async () => {
    const rule = await create(h(10));
    const far = addLocalDays(first, 70);
    expect((await post(`${rule.id}/skip`, { date: far })).status).toBe(201);

    const r = await post(`${rule.id}/unskip`, { date: far });
    expect(r.status).toBe(201);
    expect(statusAt(r.body.upcoming as Upcoming[], far, h(10))).toBe('booked');
  });

  it('si alguien ocupó el hueco, no la reactiva y dice con qué choca', async () => {
    const rule = await create(h(12));
    expect((await post(`${rule.id}/skip`, { date: week2 })).status).toBe(201);
    await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      startsAt: localToInstant(week2, h(12) + 30, TZ),
      endsAt: localToInstant(week2, h(13) + 30, TZ),
      kind: 'block',
      source: 'manual',
      blockReason: 'Mantenimiento',
    });

    const r = await post(`${rule.id}/unskip`, { date: week2 });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('RECURRING_CLASH');
    expect(r.body.message).toMatch(/Mantenimiento/);
    const b = await ds
      .getRepository(Booking)
      .findOneByOrFail({ recurringBookingId: rule.id, startsAt: localToInstant(week2, h(12), TZ) });
    expect(b.status).toBe('cancelled');
  });

  it('una fecha salteada avisa si un bloqueo la tapa, y deja de avisar cuando se quita', async () => {
    const rule = await create(h(17));
    const read = async () => {
      const r = await http().get(base()).set('Cookie', cookie);
      expect(r.status).toBe(200);
      const { upcoming } = (r.body as { id: string; upcoming: Upcoming[] }[]).find((x) => x.id === rule.id)!;
      return upcoming.find((u) => u.date === week2);
    };
    await post(`${rule.id}/skip`, { date: week2 });
    const bookings = ds.getRepository(Booking);
    const block = (courtId: string, from: number) =>
      bookings.save({
        clubId: club.id,
        courtId,
        startsAt: localToInstant(week2, from, TZ),
        endsAt: localToInstant(week2, from + 60, TZ),
        kind: 'block',
        source: 'manual',
      });

    // Un bloqueo que termina justo cuando empieza el turno no lo tapa.
    const before = await block(court.id, h(16));
    expect(await read()).toMatchObject({ status: 'skipped', courtBlocked: false });
    await bookings.update({ id: before.id }, { status: 'cancelled' });

    const over = await block(court.id, h(17) + 30);
    expect(await read()).toMatchObject({ status: 'skipped', courtBlocked: true });
    await bookings.update({ id: over.id }, { status: 'cancelled' });
    expect(await read()).toMatchObject({ status: 'skipped', courtBlocked: false });
    expect((await post(`${rule.id}/unskip`, { date: week2 })).status).toBe(201);
  });

  it('una fecha movida a otra cancha y salteada mira los bloqueos de esa otra cancha', async () => {
    const rule = await create(h(19));
    const other = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Cancha 2', sportCode: 'futbol5', slotMinutes: 60 });
    const bookings = ds.getRepository(Booking);
    await bookings.update(
      { recurringBookingId: rule.id, occurrenceDate: week2 },
      { courtId: other.id, occurrenceMoved: true },
    );
    await bookings.save({
      clubId: club.id,
      courtId: other.id,
      startsAt: localToInstant(week2, h(19), TZ),
      endsAt: localToInstant(week2, h(20), TZ),
      kind: 'block',
      source: 'manual',
      status: 'cancelled',
    });
    const free = await post(`${rule.id}/skip`, { date: week2 });
    expect((free.body.upcoming as Upcoming[]).find((u) => u.date === week2)).toMatchObject({ courtBlocked: false });

    await bookings.update({ courtId: other.id, kind: 'block' }, { status: 'confirmed' });
    const r = await http().get(base()).set('Cookie', cookie);
    const { upcoming } = (r.body as { id: string; upcoming: Upcoming[] }[]).find((x) => x.id === rule.id)!;
    expect(upcoming.find((u) => u.date === week2)).toMatchObject({ status: 'skipped', courtBlocked: true });
  });

  it('una fecha movida a otro día y salteada no vuelve sobre otro turno fijo de ese otro día', async () => {
    const rule = await create(h(9));
    const far = addLocalDays(first, 70);
    const movedTo = addLocalDays(far, 1);
    const { customerId } = await ds.getRepository(RecurringBooking).findOneByOrFail({ id: rule.id });
    await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      customerId,
      startsAt: localToInstant(movedTo, h(11), TZ),
      endsAt: localToInstant(movedTo, h(12), TZ),
      kind: 'booking',
      source: 'recurring',
      status: 'cancelled',
      cancelledBy: 'club',
      cancelledAt: new Date(),
      recurringBookingId: rule.id,
      occurrenceDate: far,
      occurrenceMoved: true,
    });
    await create(h(11), localDayOfWeek(movedTo, TZ));

    const r = await post(`${rule.id}/unskip`, { date: far });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('RECURRING_CLASH');
  });

  it('una fecha que no está salteada avisa', async () => {
    const rule = await create(h(14));
    const agendada = await post(`${rule.id}/unskip`, { date: week2 });
    expect(agendada.body.code).toBe('NOT_SKIPPED');
    const lejana = await post(`${rule.id}/unskip`, { date: addLocalDays(first, 70) });
    expect(lejana.body.code).toBe('NOT_SKIPPED');
    expect((await post(`${rule.id}/unskip`, { date: addLocalDays(first, 1) })).body.code).toBe('NOT_AN_OCCURRENCE');
  });

  it('no se toca un turno fijo de otro club ni uno dado de baja', async () => {
    expect((await post(`${otherRuleId}/unskip`, { date: first })).status).toBe(404);
    const rule = await create(h(16));
    await post(`${rule.id}/skip`, { date: week2 });
    await post(`${rule.id}/end`);
    expect((await post(`${rule.id}/unskip`, { date: week2 })).body.code).toBe('NOT_ACTIVE');
  });

  it('saltear dos veces la misma fecha a la vez deja una sola salteada', async () => {
    const rule = await create(h(18));
    const far = addLocalDays(first, 63);
    const [a, b] = await Promise.all([post(`${rule.id}/skip`, { date: far }), post(`${rule.id}/skip`, { date: far })]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(
      await ds
        .getRepository(Booking)
        .countBy({ recurringBookingId: rule.id, startsAt: localToInstant(far, h(18), TZ) }),
    ).toBe(1);
  });
});
