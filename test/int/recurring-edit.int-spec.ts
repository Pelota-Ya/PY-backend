/**
 * Editar un turno fijo desde el panel, por HTTP: cambio de horario (reagenda las fechas futuras), cambio de cancha
 * (conserva las fechas, incluidas las salteadas), cambio de cliente, nombre o precio (sin cancelar), y choques que
 * impiden guardar. Las fechas son relativas a hoy (el panel usa la hora real).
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
import { RecurringConflict } from '@/recurring-bookings/recurring-conflict.entity';
import { RecurringMaterializerService } from '@/recurring-bookings/recurring-materializer.service';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'staff@test-recurring-edit.test';
const SLUGS = ['test-recurring-edit', 'test-recurring-edit-otro'];
const h = (hours: number) => hours * 60;

type Upcoming = { startsAt: string; status: string };

describe('Panel: editar un turno fijo', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let court1: Court;
  let court2: Court;
  let otherRuleId: string;
  let cookie: string;
  // Primera fecha: pasado mañana, para que ninguna fecha del test caiga en el pasado.
  const first = addLocalDays(instantToLocalDate(new Date(), TZ), 2);
  const dow = localDayOfWeek(first, TZ);
  // "El jueves": dos días después del día del turno fijo.
  const later = addLocalDays(first, 2);
  const laterDow = localDayOfWeek(later, TZ);
  let phoneSeq = 1000;

  const http = () => request(app.getHttpServer());
  const base = () => `/clubs/${club.id}/recurring-bookings`;
  const patch = (id: string, body: object) => http().patch(`${base()}/${id}`).set('Cookie', cookie).send(body);
  const create = async (extra: object = {}) => {
    const r = await http()
      .post(base())
      .set('Cookie', cookie)
      .send({
        id: randomUUID(),
        courtId: court1.id,
        dayOfWeek: dow,
        startMinute: h(21),
        customerName: 'Los del laburo',
        customerPhone: `11 5555-${phoneSeq++}`,
        ...extra,
      });
    expect(r.status).toBe(201);
    return r.body as { id: string; upcoming: Upcoming[]; customer: { id: string } };
  };
  const rows = (recurringBookingId: string) =>
    ds.getRepository(Booking).find({ where: { recurringBookingId }, order: { startsAt: 'ASC' } });
  const at = (date: string, minute: number) => localToInstant(date, minute, TZ).toISOString();
  const openAllDay = (courtId: string, price: number) =>
    ds
      .getRepository(PriceRule)
      .save([0, 1, 2, 3, 4, 5, 6].map((d) => ({ courtId, dayOfWeek: d, startMinute: h(9), endMinute: 0, price })));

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
    club = await clubs.save({ name: 'Club Editar', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    const courts = ds.getRepository(Court);
    court1 = await courts.save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });
    court2 = await courts.save({ clubId: club.id, name: 'Cancha 2', sportCode: 'futbol5', slotMinutes: 60 });
    await openAllDay(court1.id, 30000);
    await openAllDay(court2.id, 40000);

    const other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    const otherCourt = await courts.save({ clubId: other.id, name: 'Ajena', sportCode: 'padel', slotMinutes: 60 });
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
    await ds.getRepository(ClubMember).save({ clubId: club.id, userId: user.id, role: 'staff' });
    const r = await http().post('/auth/login').send({ email: EMAIL, password: PASSWORD });
    cookie = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('pasar "los del martes 21:00" al jueves 22:00 cancela las fechas viejas y agenda las nuevas', async () => {
    const rule = await create();
    const conflict = await ds.getRepository(RecurringConflict).save({
      clubId: club.id,
      recurringBookingId: rule.id,
      startsAt: localToInstant(addLocalDays(first, 63), h(21), TZ),
    });
    const oldIds = (await rows(rule.id)).map((b) => b.id);

    const r = await patch(rule.id, { dayOfWeek: laterDow, startMinute: h(22) });
    expect(r.status).toBe(200);
    expect(r.body.cancelledCount).toBe(4);
    expect(r.body.recurringBooking).toMatchObject({ id: rule.id, dayOfWeek: laterDow, startMinute: h(22) });
    const upcoming = r.body.recurringBooking.upcoming as Upcoming[];
    expect(upcoming.map((u) => u.status)).toEqual(['booked', 'booked', 'booked', 'booked']);
    expect(upcoming[0].startsAt).toBe(at(later, h(22)));

    // Las viejas quedan canceladas en la agenda y ya no son fechas del turno fijo.
    const old = await ds.getRepository(Booking).findBy({ id: In(oldIds) });
    expect(
      old.every(
        (b) =>
          b.status === 'cancelled' && b.cancelledBy === 'club' && b.cancelledByUserId && b.recurringBookingId === null,
      ),
    ).toBe(true);
    expect((await ds.getRepository(RecurringConflict).findOneByOrFail({ id: conflict.id })).resolved).toBe(true);

    // El job de la noche no vuelve a agendar el horario viejo.
    await app.get(RecurringMaterializerService).materialize(new Date(), { clubId: club.id });
    const active = await ds.getRepository(Booking).countBy({
      courtId: court1.id,
      startsAt: localToInstant(first, h(21), TZ),
      status: 'confirmed',
    });
    expect(active).toBe(0);
  });

  it('cambiar solo la cancha conserva las fechas: la salteada sigue salteada y toma el precio de la otra cancha', async () => {
    const rule = await create({ startMinute: h(10) });
    await http()
      .post(`${base()}/${rule.id}/skip`)
      .set('Cookie', cookie)
      .send({ date: addLocalDays(first, 7) });
    const before = (await rows(rule.id)).map((b) => b.id);

    const r = await patch(rule.id, { courtId: court2.id });
    expect(r.status).toBe(200);
    expect(r.body.cancelledCount).toBe(0);
    expect((r.body.recurringBooking.upcoming as Upcoming[]).map((u) => u.status)).toEqual([
      'booked',
      'skipped',
      'booked',
      'booked',
    ]);
    const after = await rows(rule.id);
    expect(after.map((b) => b.id)).toEqual(before);
    expect(after.every((b) => b.courtId === court2.id)).toBe(true);
    expect(after.filter((b) => b.status === 'confirmed').every((b) => b.price === 40000)).toBe(true);
  });

  it('correr la hora deja salteada la fecha que el club ya había salteado', async () => {
    const rule = await create({ startMinute: h(22) });
    const week2 = addLocalDays(first, 7);
    await http().post(`${base()}/${rule.id}/skip`).set('Cookie', cookie).send({ date: week2 });

    const r = await patch(rule.id, { startMinute: h(22) + 30 });
    expect(r.status).toBe(200);
    expect(r.body.cancelledCount).toBe(3);
    const upcoming = r.body.recurringBooking.upcoming as Upcoming[];
    expect(upcoming.find((u) => u.startsAt === at(week2, h(22) + 30))?.status).toBe('skipped');
    expect(upcoming.filter((u) => u.status === 'booked')).toHaveLength(3);
  });

  it('el job que ya había leído el turno fijo no agenda fechas con el horario viejo si se editó', async () => {
    const rule = await create({ startMinute: h(15), customerName: 'Job viejo' });
    const stale = await ds
      .getRepository(RecurringBooking)
      .findOneOrFail({ where: { id: rule.id }, relations: { club: true } });
    // Se borra una fecha agendada para que el job tenga algo para crear con los datos viejos.
    const week3 = localToInstant(addLocalDays(first, 14), h(15), TZ);
    expect((await patch(rule.id, { durationMinutes: 30 })).status).toBe(200);
    await ds.getRepository(Booking).delete({ recurringBookingId: rule.id, startsAt: week3 });

    await app.get(RecurringMaterializerService).materializeOne(stale);
    expect(await ds.getRepository(Booking).countBy({ recurringBookingId: rule.id, startsAt: week3 })).toBe(0);
  });

  it('se puede correr media hora o alargar sin chocar con sus propias fechas', async () => {
    const rule = await create({ startMinute: h(12) });
    const longer = await patch(rule.id, { durationMinutes: 90 });
    expect(longer.status).toBe(200);
    const [firstRow] = await rows(rule.id);
    expect(firstRow.endsAt.toISOString()).toBe(at(first, h(13) + 30));

    const moved = await patch(rule.id, { startMinute: h(12) + 30 });
    expect(moved.status).toBe(200);
    expect(moved.body.recurringBooking.upcoming[0].startsAt).toBe(at(first, h(12) + 30));
  });

  it('cambiar cliente, nombre o precio actualiza las fechas futuras sin cancelarlas', async () => {
    const rule = await create({ startMinute: h(14), label: 'Viejo' });
    const before = (await rows(rule.id)).map((b) => b.id);

    const r = await patch(rule.id, {
      label: 'Los nuevos',
      price: 25000,
      customerName: 'Juan Nuevo',
      customerPhone: '11 4444-0001',
    });
    expect(r.status).toBe(200);
    expect(r.body.cancelledCount).toBe(0);
    expect(r.body.recurringBooking).toMatchObject({
      label: 'Los nuevos',
      price: 25000,
      customer: { name: 'Juan Nuevo', phone: '+5491144440001' },
    });
    const after = await rows(rule.id);
    expect(after.map((b) => b.id)).toEqual(before);
    expect(after.every((b) => b.status === 'confirmed' && b.price === 25000)).toBe(true);
    expect(new Set(after.map((b) => b.customerId))).toEqual(new Set([r.body.recurringBooking.customer.id]));

    // Sin precio fijo vuelve al de la franja; nombre vacío lo borra.
    const back = await patch(rule.id, { price: null, label: '  ' });
    expect(back.body.recurringBooking).toMatchObject({ price: null, label: null });
    expect((await rows(rule.id)).every((b) => b.price === 30000)).toBe(true);
  });

  it('si una fecha nueva choca, no se guarda nada y dice con qué choca', async () => {
    const rule = await create({ startMinute: h(16) });
    const far = addLocalDays(first, 21);
    await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court1.id,
      startsAt: localToInstant(far, h(17), TZ),
      endsAt: localToInstant(far, h(19), TZ),
      kind: 'block',
      source: 'manual',
      blockReason: 'Torneo',
    });
    const r = await patch(rule.id, { startMinute: h(17), price: 1 });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('RECURRING_CLASH');
    expect(r.body.message).toMatch(/Torneo/);

    const saved = await ds.getRepository(RecurringBooking).findOneByOrFail({ id: rule.id });
    expect([saved.startMinute, saved.price]).toEqual([h(16), null]);
    expect((await rows(rule.id)).every((b) => b.status === 'confirmed' && b.price === 30000)).toBe(true);
  });

  it('no se pisa con otro turno fijo del club', async () => {
    const a = await create({ startMinute: h(19) });
    const b = await create({ startMinute: h(20) });
    const r = await patch(b.id, { startMinute: h(19) + 30 });
    expect(r.body.code).toBe('RECURRING_CLASH');
    expect(r.body.details.clashes[0]).toMatchObject({ type: 'recurring', recurringBookingId: a.id });
  });

  it('valida horario, campos y pertenencia', async () => {
    const rule = await create({ startMinute: h(9) });
    expect((await patch(rule.id, { startMinute: h(23) + 30 })).body.code).toBe('OUTSIDE_HOURS');
    expect((await patch(rule.id, { durationMinutes: 50 })).body.code).toBe('BAD_RANGE');
    expect((await patch(rule.id, { dayOfWeek: null })).status).toBe(400);
    expect((await patch(rule.id, { customerName: 'Sin teléfono' })).status).toBe(400);
    expect((await patch(rule.id, { courtId: randomUUID() })).status).toBe(404);
    expect((await patch(rule.id, { startsOn: first })).status).toBe(400);
    expect((await patch(otherRuleId, { price: 1 })).status).toBe(404);
  });

  it('un turno fijo dado de baja no se edita', async () => {
    const rule = await create({ startMinute: h(11), customerName: 'Baja' });
    await http().post(`${base()}/${rule.id}/end`).set('Cookie', cookie);
    expect((await patch(rule.id, { price: 1 })).body.code).toBe('NOT_ACTIVE');
  });
});
