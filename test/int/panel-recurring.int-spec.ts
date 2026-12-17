/**
 * Turnos fijos desde el panel, por HTTP: alta (con sus fechas agendadas en el momento), choques que impiden crearlo,
 * fechas salteadas, baja y avisos de choque resueltos. Las fechas son relativas a hoy (el panel usa la hora real).
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In, IsNull } from 'typeorm';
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
import { RecurringConflict } from '@/recurring-bookings/recurring-conflict.entity';
import { RecurringMaterializerService } from '@/recurring-bookings/recurring-materializer.service';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const PASSWORD = 'una-clave-de-prueba';
const mail = (who: string) => `${who}@test-panel-recurring.test`;
const SLUGS = ['test-panel-recurring', 'test-panel-recurring-otro'];
const h = (hours: number) => hours * 60;

describe('Panel: turnos fijos', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let court: Court;
  let otherRule: RecurringBooking;
  let otherConflictId: string;
  const cookies: Record<string, string> = {};
  // Primera fecha: pasado mañana, para que ninguna fecha del test caiga en el pasado.
  const first = addLocalDays(instantToLocalDate(new Date(), TZ), 2);
  const dow = localDayOfWeek(first, TZ);
  const ruleId = randomUUID();

  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({
    get: (path: string) => http().get(path).set('Cookie', cookies[who]),
    post: (path: string, body: object = {}) => http().post(path).set('Cookie', cookies[who]).send(body),
  });
  const base = () => `/clubs/${club.id}`;
  const body = (extra: object = {}) => ({
    id: randomUUID(),
    courtId: court.id,
    dayOfWeek: dow,
    startMinute: h(21),
    customerName: 'Los del laburo',
    customerPhone: '11 5555-1234',
    ...extra,
  });

  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: In([mail('owner'), mail('staff')]) });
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
    club = await clubs.save({ name: 'Club Fijos', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });
    // Abierta todos los días de 9 a 24.
    await ds.getRepository(PriceRule).save(
      [0, 1, 2, 3, 4, 5, 6].map((d) => ({
        courtId: court.id,
        dayOfWeek: d,
        startMinute: h(9),
        endMinute: 0,
        price: 30000,
      })),
    );

    // Otro club con un turno fijo y un aviso de choque: nada de eso se toca desde el primero.
    const other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    const otherCourt = await ds
      .getRepository(Court)
      .save({ clubId: other.id, name: 'Ajena', sportCode: 'padel', slotMinutes: 60 });
    const otherCustomer = await ds
      .getRepository(Customer)
      .save({ clubId: other.id, name: 'Ajeno', phoneE164: '+5491100000000' });
    otherRule = await ds.getRepository(RecurringBooking).save({
      clubId: other.id,
      courtId: otherCourt.id,
      customerId: otherCustomer.id,
      dayOfWeek: dow,
      startMinute: h(20),
      durationMinutes: 60,
      startsOn: first,
    });
    otherConflictId = (
      await ds.getRepository(RecurringConflict).save({
        clubId: other.id,
        recurringBookingId: otherRule.id,
        startsAt: localToInstant(first, h(20), TZ),
      })
    ).id;

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const role of ['owner', 'staff'] as const) {
      const user = await ds.getRepository(User).save({ email: mail(role), name: role, passwordHash });
      await ds.getRepository(ClubMember).save({ clubId: club.id, userId: user.id, role });
      const r = await http()
        .post('/auth/login')
        .send({ email: mail(role), password: PASSWORD });
      cookies[role] = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
    }
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('el encargado crea un turno fijo y sus próximas 4 fechas quedan agendadas en el momento', async () => {
    const r = await as('staff').post(`${base()}/recurring-bookings`, body({ id: ruleId, label: 'Los del martes' }));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      id: ruleId,
      courtName: 'Cancha 1',
      durationMinutes: 60,
      startsOn: instantToLocalDate(new Date(), TZ),
      endsOn: null,
      active: true,
      label: 'Los del martes',
      customer: { name: 'Los del laburo', phone: '+5491155551234' },
    });
    expect(r.body.upcoming.map((u: { status: string }) => u.status)).toEqual(['booked', 'booked', 'booked', 'booked']);
    expect(r.body.upcoming[0].startsAt).toBe(localToInstant(first, h(21), TZ).toISOString());
    const bookings = await ds.getRepository(Booking).findBy({ recurringBookingId: ruleId });
    expect(bookings.every((b) => b.price === 30000 && b.source === 'recurring')).toBe(true);
  });

  it('reintentar el alta con el mismo id no la duplica', async () => {
    const r = await as('staff').post(`${base()}/recurring-bookings`, body({ id: ruleId }));
    expect(r.status).toBe(201);
    expect(await ds.getRepository(RecurringBooking).countBy({ clubId: club.id })).toBe(1);
    expect(await ds.getRepository(Booking).countBy({ recurringBookingId: ruleId })).toBe(4);
  });

  it('no se crea si se pisa con otro turno fijo, y nombra con cuál (una sola vez, no por cada fecha)', async () => {
    const r = await as('owner').post(`${base()}/recurring-bookings`, body({ startMinute: h(21) + 30 }));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('RECURRING_CLASH');
    expect(r.body.message).toMatch(/^Choca con el turno fijo de Los del martes \(\p{L}+ 21:00\)\.$/u);
    expect(r.body.details.clashes).toHaveLength(1);
    expect(await ds.getRepository(RecurringBooking).countBy({ clubId: club.id })).toBe(1);
  });

  it('no se crea si alguna fecha choca con un bloqueo, aunque sea más allá de las 4 semanas', async () => {
    const far = addLocalDays(first, 42);
    await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      startsAt: localToInstant(far, h(18), TZ),
      endsAt: localToInstant(far, h(20), TZ),
      kind: 'block',
      source: 'manual',
      blockReason: 'Torneo',
    });
    const r = await as('owner').post(`${base()}/recurring-bookings`, body({ startMinute: h(19) }));
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/^Choca con el bloqueo del \p{L}+ \d+\/\d+ de 18:00 a 20:00 \(Torneo\)\.$/u);
    expect(r.body.details.clashes[0]).toMatchObject({ type: 'block', blockReason: 'Torneo' });
  });

  it('con fecha de fin antes del choque, se crea', async () => {
    const r = await as('owner').post(
      `${base()}/recurring-bookings`,
      body({
        startMinute: h(19),
        endsOn: addLocalDays(first, 35),
        customerPhone: '11 5555-0000',
        customerName: 'Pepe',
      }),
    );
    expect(r.status).toBe(201);
    expect(r.body.endsOn).toBe(addLocalDays(first, 35));
  });

  it('valida horario, fechas y cancha', async () => {
    const post = (extra: object) => as('owner').post(`${base()}/recurring-bookings`, body(extra));
    expect((await post({ startMinute: h(8) })).body.code).toBe('OUTSIDE_HOURS');
    expect((await post({ startMinute: h(23) + 30 })).body.code).toBe('OUTSIDE_HOURS'); // termina 00:30, cierra a las 24
    expect((await post({ startsOn: addLocalDays(first, -10) })).body.code).toBe('PAST_DATE');
    expect((await post({ startsOn: first, endsOn: addLocalDays(first, -1) })).body.code).toBe('BAD_RANGE');
    expect((await post({ startsOn: addLocalDays(first, 1), endsOn: addLocalDays(first, 3) })).body.code).toBe(
      'NO_DATES',
    );
    expect((await post({ durationMinutes: 50 })).body.code).toBe('BAD_RANGE');
    expect((await post({ courtId: randomUUID() })).status).toBe(404);
    expect((await post({ dayOfWeek: 7 })).status).toBe(400);
    expect(await ds.getRepository(RecurringBooking).countBy({ clubId: club.id })).toBe(2);
  });

  it('saltear una fecha agendada la cancela; una todavía no agendada no la crea el job', async () => {
    const week2 = addLocalDays(first, 7);
    const r = await as('staff').post(`${base()}/recurring-bookings/${ruleId}/skip`, { date: week2 });
    expect(r.status).toBe(201);
    expect(r.body.upcoming[1]).toMatchObject({ status: 'skipped' });

    const week6 = addLocalDays(first, 35);
    expect((await as('staff').post(`${base()}/recurring-bookings/${ruleId}/skip`, { date: week6 })).status).toBe(201);
    const later = new Date(localToInstant(addLocalDays(first, 14), h(12), TZ));
    await app.get(RecurringMaterializerService).materialize(later, { clubId: club.id });
    const skipped = await ds
      .getRepository(Booking)
      .findOneByOrFail({ recurringBookingId: ruleId, startsAt: localToInstant(week6, h(21), TZ) });
    expect(skipped.status).toBe('cancelled');

    const wrongDay = await as('staff').post(`${base()}/recurring-bookings/${ruleId}/skip`, {
      date: addLocalDays(first, 1),
    });
    expect(wrongDay.body.code).toBe('NOT_AN_OCCURRENCE');
  });

  it('el aviso de choque de una fecha se resuelve; el de otro club da 404', async () => {
    const conflict = await ds.getRepository(RecurringConflict).save({
      clubId: club.id,
      recurringBookingId: ruleId,
      startsAt: localToInstant(addLocalDays(first, 63), h(21), TZ),
    });
    const r = await as('staff').post(`${base()}/recurring-conflicts/${conflict.id}/resolve`);
    expect(r.status).toBe(201);
    expect((await ds.getRepository(RecurringConflict).findOneByOrFail({ id: conflict.id })).resolved).toBe(true);
    expect((await as('staff').post(`${base()}/recurring-conflicts/${otherConflictId}/resolve`)).status).toBe(404);
  });

  it('un turno fijo de otro club no se ve ni se toca', async () => {
    const list = await as('owner').get(`${base()}/recurring-bookings`);
    expect(list.body.map((r: { id: string }) => r.id)).not.toContain(otherRule.id);
    expect((await as('owner').post(`${base()}/recurring-bookings/${otherRule.id}/end`)).status).toBe(404);
    expect((await as('owner').post(`${base()}/recurring-bookings/${otherRule.id}/skip`, { date: first })).status).toBe(
      404,
    );
  });

  it('la baja cancela las fechas futuras y deja de listarse; la segunda vez avisa', async () => {
    const r = await as('staff').post(`${base()}/recurring-bookings/${ruleId}/end`);
    expect(r.status).toBe(201);
    // 5 agendadas (el job del test anterior corrió 2 semanas adelante y sumó una), 1 ya salteada.
    expect(r.body.cancelledCount).toBe(4);
    expect(r.body.recurringBooking).toMatchObject({ active: false, endsOn: instantToLocalDate(new Date(), TZ) });
    const repo = ds.getRepository(Booking);
    expect(await repo.countBy({ recurringBookingId: ruleId, status: 'confirmed' })).toBe(0);
    expect(await repo.countBy({ recurringBookingId: ruleId, cancelledByUserId: IsNull() })).toBe(0);

    const list = await as('staff').get(`${base()}/recurring-bookings`);
    expect(list.body.map((x: { id: string }) => x.id)).not.toContain(ruleId);
    expect((await as('staff').post(`${base()}/recurring-bookings/${ruleId}/end`)).body.code).toBe('NOT_ACTIVE');
  });

  it('después de la baja, ese horario se puede volver a tomar con otro turno fijo', async () => {
    const r = await as('owner').post(
      `${base()}/recurring-bookings`,
      body({ startMinute: h(21) + 30, customerName: 'Nuevos' }),
    );
    expect(r.status).toBe(201);
  });
  it('dos altas a la vez con el mismo id (doble toque): las dos responden bien y queda una sola', async () => {
    const twice = body({ id: randomUUID(), startMinute: h(10), customerName: 'Doble', customerPhone: '11 5555-2222' });
    const [a, b] = await Promise.all([
      as('owner').post(`${base()}/recurring-bookings`, twice),
      as('owner').post(`${base()}/recurring-bookings`, twice),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await ds.getRepository(RecurringBooking).countBy({ id: twice.id })).toBe(1);
  });

  it('un choque no crea ni renombra al cliente', async () => {
    const r = await as('owner').post(
      `${base()}/recurring-bookings`,
      body({ startMinute: h(10), customerName: 'Otro Nombre', customerPhone: '11 5555-2222' }),
    );
    expect(r.body.code).toBe('RECURRING_CLASH');
    const customer = await ds.getRepository(Customer).findOneByOrFail({ clubId: club.id, phoneE164: '+5491155552222' });
    expect(customer.name).toBe('Doble');
  });

  it('no deja crear un turno que cruza un hueco del horario (la siesta)', async () => {
    const siesta = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Cancha Siesta', sportCode: 'padel', slotMinutes: 60 });
    await ds.getRepository(PriceRule).save(
      [0, 1, 2, 3, 4, 5, 6].flatMap((d) => [
        { courtId: siesta.id, dayOfWeek: d, startMinute: h(8), endMinute: h(13), price: 20000 },
        { courtId: siesta.id, dayOfWeek: d, startMinute: h(14), endMinute: 0, price: 20000 },
      ]),
    );
    const r = await as('owner').post(
      `${base()}/recurring-bookings`,
      body({ courtId: siesta.id, startMinute: h(12), durationMinutes: 180 }),
    );
    expect(r.body.code).toBe('OUTSIDE_HOURS');
  });

  it('el job no vuelve a agendar fechas de un turno fijo dado de baja, y resuelve avisos de fechas que se liberaron', async () => {
    const created = await as('owner').post(
      `${base()}/recurring-bookings`,
      body({ startMinute: h(12), customerName: 'Job', customerPhone: '11 5555-3333' }),
    );
    const id = created.body.id as string;
    // Un aviso viejo de la segunda fecha, que en realidad ya está agendada.
    const stale = await ds.getRepository(RecurringConflict).save({
      clubId: club.id,
      recurringBookingId: id,
      startsAt: localToInstant(addLocalDays(first, 7), h(12), TZ),
    });
    expect(created.body.upcoming.filter((u: { status: string }) => u.status === 'conflict')).toHaveLength(0);
    // La quinta semana todavía no estaba agendada: el job la agenda y su aviso (si lo hubiera) queda resuelto.
    const week5 = localToInstant(addLocalDays(first, 28), h(12), TZ);
    const fresh = await ds
      .getRepository(RecurringConflict)
      .save({ clubId: club.id, recurringBookingId: id, startsAt: week5 });
    const svc = app.get(RecurringMaterializerService);
    await svc.materialize(localToInstant(addLocalDays(first, 7), h(13), TZ), { clubId: club.id });
    expect((await ds.getRepository(RecurringConflict).findOneByOrFail({ id: fresh.id })).resolved).toBe(true);
    expect((await ds.getRepository(RecurringConflict).findOneByOrFail({ id: stale.id })).resolved).toBe(false);

    await as('owner').post(`${base()}/recurring-bookings/${id}/end`);
    await svc.materialize(localToInstant(addLocalDays(first, 14), h(13), TZ), { clubId: club.id });
    expect(await ds.getRepository(Booking).countBy({ recurringBookingId: id, status: 'confirmed' })).toBe(0);
  });

  it('no se saltean fechas de más de un año adelante', async () => {
    const created = await as('owner').post(
      `${base()}/recurring-bookings`,
      body({ startMinute: h(15), customerName: 'Lejos', customerPhone: '11 5555-4444' }),
    );
    const r = await as('owner').post(`${base()}/recurring-bookings/${created.body.id}/skip`, {
      date: addLocalDays(first, 7 * 60),
    });
    expect(r.body.code).toBe('TOO_FAR');
  });
});
