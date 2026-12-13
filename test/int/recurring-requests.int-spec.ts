/**
 * Pedido de turno fijo desde la web: el jugador lo pide al reservar, el club lo aprueba (se crea el turno fijo y la
 * reserva pasa a ser su primera fecha) o no. Fechas relativas a hoy (las rutas usan la hora real).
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
import { PublicBookingsService } from '@/bookings/public-bookings.service';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { RecurringRequestsService } from '@/recurring-bookings/recurring-requests.service';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const PASSWORD = 'una-clave-de-prueba';
const mail = (who: string) => `${who}@test-recurring-requests.test`;
const SLUGS = ['test-recurring-requests', 'test-recurring-requests-otro'];
const h = (hours: number) => hours * 60;

describe('Pedido de turno fijo desde la web', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  let court: Court;
  const cookies: Record<string, string> = {};
  // Pasado mañana: lejos del plazo de aprobación y de la anticipación mínima.
  const day = addLocalDays(instantToLocalDate(new Date(), TZ), 2);
  let phoneN = 0;

  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({
    get: (path: string) => http().get(path).set('Cookie', cookies[who]),
    post: (path: string) => http().post(path).set('Cookie', cookies[who]).send({}),
  });
  const base = (c: Club = club) => `/clubs/${c.id}`;
  /** Reserva web como la hace el jugador (sin pasar por el captcha). */
  const book = async (hour: number, wantsRecurring = true, date = day, c: Club = club, courtId = court.id) => {
    phoneN++;
    return app.get(PublicBookingsService).create(c, {
      courtId,
      startsAt: localToInstant(date, h(hour), TZ),
      name: `Jugador ${phoneN}`,
      phone: `11 6100-${String(1000 + phoneN)}`,
      wantsRecurring,
    });
  };

  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: In([mail('staff')]) });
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
    club = await clubs.save({ name: 'Club Pedidos', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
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

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const user = await ds.getRepository(User).save({ email: mail('staff'), name: 'staff', passwordHash });
    await ds.getRepository(ClubMember).save({ clubId: club.id, userId: user.id, role: 'staff' });
    const r = await http()
      .post('/auth/login')
      .send({ email: mail('staff'), password: PASSWORD });
    cookies.staff = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('el jugador pide el turno fijo al reservar y lo ve pendiente en su reserva', async () => {
    const { manageToken, booking } = await book(21);
    expect(booking.recurringRequest).toBe('pending');
    const r = await http().get(`/public/bookings/${manageToken}`);
    expect(r.body.recurringRequest).toBe('pending');

    const plain = await book(10, false);
    expect(plain.booking.recurringRequest).toBeNull();
  });

  it('el encargado ve los pedidos pendientes', async () => {
    const r = await as('staff').get(`${base()}/recurring-requests`);
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(1);
    expect(r.body[0]).toMatchObject({ recurringRequest: 'pending', source: 'web' });
  });

  it('"Hacerlo fijo" crea el turno fijo y la reserva es su primera fecha (no se duplica)', async () => {
    const { manageToken, booking } = await book(19);
    const r = await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/approve`);
    expect(r.status).toBe(201);
    expect(r.body.booking).toMatchObject({ id: booking.id, recurringRequest: 'approved' });
    expect(r.body.recurringBooking).toMatchObject({
      startMinute: h(19),
      durationMinutes: 60,
      startsOn: day,
      price: null,
    });
    const ruleId = r.body.recurringBooking.id as string;
    expect(r.body.booking.recurringBookingId).toBe(ruleId);
    const dates = await ds
      .getRepository(Booking)
      .find({ where: { recurringBookingId: ruleId }, order: { startsAt: 'ASC' } });
    expect(dates[0].id).toBe(booking.id);
    expect(new Set(dates.map((d) => d.startsAt.getTime())).size).toBe(dates.length);
    expect(dates.length).toBeGreaterThanOrEqual(4);

    expect((await http().get(`/public/bookings/${manageToken}`)).body.recurringRequest).toBe('approved');
    // Ya no está pendiente: aprobarlo de nuevo avisa.
    expect((await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/approve`)).body.code).toBe(
      'NOT_PENDING',
    );
  });

  it('no se hace fijo si una fecha futura choca, y dice con qué', async () => {
    // Otra reserva en el mismo horario la semana siguiente.
    await book(17, false, addLocalDays(day, 7));
    const { booking } = await book(17, true);
    const r = await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/approve`);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('RECURRING_CLASH');
    expect(r.body.message).toMatch(/^Choca con el turno de Jugador \d+ del \p{L}+ \d+\/\d+ a las 17:00\.$/u);
    expect(await ds.getRepository(RecurringBooking).countBy({ clubId: club.id, startMinute: h(17) })).toBe(0);
    expect((await ds.getRepository(Booking).findOneByOrFail({ id: booking.id })).recurringRequest).toBe('pending');
  });

  it('"No" deja la reserva en pie y el pedido como no aprobado', async () => {
    const { manageToken, booking } = await book(15);
    const r = await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/reject`);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'confirmed', recurringRequest: 'rejected' });
    expect((await http().get(`/public/bookings/${manageToken}`)).body.recurringRequest).toBe('rejected');
    expect((await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/reject`)).body.code).toBe(
      'NOT_PENDING',
    );
  });

  it('si el jugador cancela la reserva, el pedido deja de estar pendiente', async () => {
    const { manageToken, booking } = await book(13);
    await app.get(PublicBookingsService).cancelByToken(manageToken);
    const list = await as('staff').get(`${base()}/recurring-requests`);
    expect(list.body.map((b: { id: string }) => b.id)).not.toContain(booking.id);
    expect((await http().get(`/public/bookings/${manageToken}`)).body.recurringRequest).toBeNull();
    expect((await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/approve`)).body.code).toBe(
      'NOT_PENDING',
    );
  });

  it('un pedido no queda pendiente en la base cuando la reserva deja de estar activa', async () => {
    const stored = async (id: string) => (await ds.getRepository(Booking).findOneByOrFail({ id })).recurringRequest;
    // Al día siguiente, para no chocar con los horarios de los otros tests.
    const next = addLocalDays(day, 1);
    const cancelled = await book(10, true, next);
    await app.get(PublicBookingsService).cancelByToken(cancelled.manageToken);
    expect(await stored(cancelled.booking.id)).toBeNull();
    // Lo cumple la base (trigger), no cada camino: vale igual para "no vino", jugado o cualquier UPDATE futuro.
    for (const status of ['completed', 'no_show'] as const) {
      const { booking } = await book(status === 'completed' ? 11 : 12, true, next);
      await ds.getRepository(Booking).update({ id: booking.id }, { status });
      expect(await stored(booking.id)).toBeNull();
    }
    // Un pedido ya resuelto se conserva aunque la reserva se cancele.
    const rejected = await book(13, true, next);
    await as('staff').post(`${base()}/bookings/${rejected.booking.id}/recurring-request/reject`);
    await app.get(PublicBookingsService).cancelByToken(rejected.manageToken);
    expect(await stored(rejected.booking.id)).toBe('rejected');
  });

  it('aprobar el fijo de un número nuevo pendiente de aprobación también aprueba la reserva', async () => {
    await ds.getRepository(Club).update({ id: club.id }, { requireApprovalForNew: true });
    club = await ds.getRepository(Club).findOneByOrFail({ id: club.id });
    const { booking } = await book(11);
    expect(booking.status).toBe('pending_approval');
    const r = await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/approve`);
    expect(r.status).toBe(201);
    expect(r.body.booking).toMatchObject({ status: 'confirmed', recurringRequest: 'approved' });
    expect(r.body.booking.approvedAt).not.toBeNull();
  });

  it('un número que se bloqueó después de pedirlo no se hace fijo', async () => {
    const { booking } = await book(12);
    await ds.getRepository(Customer).update({ id: booking.customerId! }, { trustOverride: 'blocked' });
    const r = await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/approve`);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('CUSTOMER_BLOCKED');
    expect(await ds.getRepository(RecurringBooking).countBy({ customerId: booking.customerId! })).toBe(0);
  });

  it('las otras reservas del jugador en ese horario pasan a ser fechas del turno fijo, no un choque', async () => {
    const phone = '11 6200-0001';
    const create = (date: string) =>
      app.get(PublicBookingsService).create(club, {
        courtId: court.id,
        startsAt: localToInstant(date, h(14), TZ),
        name: 'Juan',
        phone,
        wantsRecurring: true,
      });
    const first = await create(day);
    const second = await create(addLocalDays(day, 7));
    const r = await as('staff').post(`${base()}/bookings/${first.booking.id}/recurring-request/approve`);
    expect(r.status).toBe(201);
    const ruleId = r.body.recurringBooking.id as string;
    const next = await ds.getRepository(Booking).findOneByOrFail({ id: second.booking.id });
    expect(next).toMatchObject({ recurringBookingId: ruleId, recurringRequest: 'approved', status: 'confirmed' });
    const dates = await ds.getRepository(Booking).findBy({ recurringBookingId: ruleId });
    expect(new Set(dates.map((d) => d.startsAt.getTime())).size).toBe(dates.length);
  });

  it('no se hace fijo si la cancha ya cierra antes de ese horario', async () => {
    const { booking } = await book(22);
    await ds.getRepository(PriceRule).update({ courtId: court.id }, { endMinute: h(22) });
    try {
      const r = await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/approve`);
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('OUTSIDE_HOURS');
    } finally {
      await ds.getRepository(PriceRule).update({ courtId: court.id }, { endMinute: 0 });
    }
  });

  it('dos "Hacerlo fijo" a la vez crean un solo turno fijo', async () => {
    const { booking } = await book(16);
    const path = `${base()}/bookings/${booking.id}/recurring-request/approve`;
    const results = await Promise.all([as('staff').post(path), as('staff').post(path)]);
    expect(results.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(await ds.getRepository(RecurringBooking).countBy({ clubId: club.id, startMinute: h(16) })).toBe(1);
  });

  it('aprobar mientras el jugador cancela no deja un estado a medias', async () => {
    const { manageToken, booking } = await book(18);
    const [approve] = await Promise.all([
      as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/approve`),
      app.get(PublicBookingsService).cancelByToken(manageToken),
    ]);
    const rules = await ds.getRepository(RecurringBooking).countBy({ clubId: club.id, startMinute: h(18) });
    expect(approve.status === 201 ? rules : approve.body.code).toBe(approve.status === 201 ? 1 : 'NOT_PENDING');
    expect(approve.status === 201 || rules === 0).toBe(true);
    expect((await ds.getRepository(Booking).findOneByOrFail({ id: booking.id })).status).toBe('cancelled');
  });

  it('un turno que ya empezó no se hace fijo', async () => {
    const { booking } = await book(9);
    const user = await ds.getRepository(User).findOneByOrFail({ email: mail('staff') });
    const later = new Date(booking.startsAt.getTime() + 60_000);
    await expect(app.get(RecurringRequestsService).approve(club, user.id, booking.id, later)).rejects.toMatchObject({
      response: { code: 'NOT_PENDING' },
    });
  });

  it('un pedido de otro club no se ve ni se toca', async () => {
    const otherCourt = await ds
      .getRepository(Court)
      .save({ clubId: other.id, name: 'Ajena', sportCode: 'padel', slotMinutes: 60 });
    await ds
      .getRepository(PriceRule)
      .save({ courtId: otherCourt.id, dayOfWeek: 0, startMinute: h(9), endMinute: 0, price: 1 });
    await ds.getRepository(PriceRule).save(
      [1, 2, 3, 4, 5, 6].map((d) => ({
        courtId: otherCourt.id,
        dayOfWeek: d,
        startMinute: h(9),
        endMinute: 0,
        price: 1,
      })),
    );
    const { booking } = await book(20, true, day, other, otherCourt.id);
    expect((await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/approve`)).status).toBe(404);
    expect((await as('staff').post(`${base()}/bookings/${booking.id}/recurring-request/reject`)).status).toBe(404);
    expect((await as('staff').get(`${base(other)}/recurring-requests`)).status).toBe(404);
  });
});
