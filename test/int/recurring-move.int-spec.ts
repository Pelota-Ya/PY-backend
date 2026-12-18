/**
 * Cambiar una sola fecha de un turno fijo, y editarlo desde una fecha (con su vista previa), por HTTP. Las fechas son
 * relativas a hoy (el panel usa la hora real).
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AdminAudit } from '@/admin/admin-audit.entity';
import { AppModule } from '@/app.module';
import { addLocalDays, instantToLocalDate, localDayOfWeek, localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { CourtDeletionService } from '@/courts/court-deletion.service';
import { CourtEditorService } from '@/courts/court-editor.service';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { RecurringConflict } from '@/recurring-bookings/recurring-conflict.entity';
import { RecurringMaterializerService } from '@/recurring-bookings/recurring-materializer.service';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'staff@test-recurring-move.test';
const SLUGS = ['test-recurring-move', 'test-recurring-move-otro'];
const h = (hours: number) => hours * 60;

type Upcoming = { date: string; startsAt: string; endsAt: string; courtId: string; status: string; moved: boolean };

describe('Panel: mover una fecha y editar desde una fecha', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let court1: Court;
  let court2: Court;
  let otherRuleId: string;
  let otherCourtId: string;
  let cookie: string;
  let staffId: string;
  // Primera fecha: pasado mañana, para que ninguna fecha del test caiga en el pasado.
  const first = addLocalDays(instantToLocalDate(new Date(), TZ), 2);
  const dow = localDayOfWeek(first, TZ);
  // "El jueves": dos días después del día del turno fijo.
  const later = addLocalDays(first, 2);
  const laterDow = localDayOfWeek(later, TZ);
  const week = (n: number) => addLocalDays(first, 7 * n);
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
  const post = (path: string, body: object = {}) => http().post(`${base()}/${path}`).set('Cookie', cookie).send(body);
  const move = (id: string, date: string, body: object) => post(`${id}/dates/${date}/move`, body);
  const list = async () =>
    (await http().get(base()).set('Cookie', cookie)).body as { id: string; startsOn: string; endsOn: string | null }[];
  const block = (date: string, minute: number) =>
    ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court1.id,
      startsAt: localToInstant(date, minute, TZ),
      endsAt: localToInstant(date, minute + 60, TZ),
      kind: 'block',
      source: 'manual',
    });
  const runJob = () => app.get(RecurringMaterializerService).materialize(new Date(), { clubId: club.id });
  const dateOf = (body: { upcoming: Upcoming[] }, date: string) => body.upcoming.find((u) => u.date === date);
  const at = (date: string, minute: number) => localToInstant(date, minute, TZ).toISOString();
  const openAllDay = (courtId: string, price: number) =>
    ds
      .getRepository(PriceRule)
      .save([0, 1, 2, 3, 4, 5, 6].map((d) => ({ courtId, dayOfWeek: d, startMinute: h(9), endMinute: 0, price })));

  const clean = async () => {
    const users = await ds.getRepository(User).findBy({ email: EMAIL });
    if (users.length) await ds.getRepository(AdminAudit).delete({ actorUserId: In(users.map((u) => u.id)) });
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
    club = await clubs.save({ name: 'Club Mover', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    const courts = ds.getRepository(Court);
    court1 = await courts.save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });
    court2 = await courts.save({ clubId: club.id, name: 'Cancha 2', sportCode: 'futbol5', slotMinutes: 60 });
    await openAllDay(court1.id, 30000);
    await openAllDay(court2.id, 40000);

    const other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    const otherCourt = await courts.save({ clubId: other.id, name: 'Ajena', sportCode: 'padel', slotMinutes: 60 });
    otherCourtId = otherCourt.id;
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
    staffId = user.id;
    await ds.getRepository(ClubMember).save({ clubId: club.id, userId: user.id, role: 'staff' });
    const r = await http().post('/auth/login').send({ email: EMAIL, password: PASSWORD });
    cookie = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  // Cada prueba arranca con la agenda del club vacía: las horas se pueden repetir.
  beforeEach(async () => {
    await ds.getRepository(Booking).delete({ clubId: club.id });
    await ds.getRepository(RecurringBooking).delete({ clubId: club.id });
  });

  describe('mover una fecha', () => {
    it('la pasa a la madrugada de esa noche (franja hasta las 2), y después solo de cancha sin perder la hora', async () => {
      const courts = ds.getRepository(Court);
      const night = await courts.save({ clubId: club.id, name: 'Nocturna', sportCode: 'futbol5', slotMinutes: 60 });
      const night2 = await courts.save({ clubId: club.id, name: 'Nocturna 2', sportCode: 'futbol5', slotMinutes: 60 });
      await ds
        .getRepository(PriceRule)
        .save(
          [night.id, night2.id].flatMap((courtId) =>
            [0, 1, 2, 3, 4, 5, 6].map((d) => ({
              courtId,
              dayOfWeek: d,
              startMinute: h(18),
              endMinute: h(2),
              price: 30000,
            })),
          ),
        );
      try {
        const rule = await create({ courtId: night.id });
        const r = await move(rule.id, week(1), { startMinute: h(25) });
        expect(r.status).toBe(201);
        expect(dateOf(r.body, week(1))).toMatchObject({
          startsAt: at(week(1), h(25)),
          endsAt: at(week(1), h(26)),
          moved: true,
        });
        // Sin mandar la hora, sigue en la madrugada (no salta a la 01:00 del mismo día, que está cerrado).
        const r2 = await move(rule.id, week(1), { courtId: night2.id });
        expect(r2.status).toBe(201);
        expect(dateOf(r2.body, week(1))).toMatchObject({ startsAt: at(week(1), h(25)), courtId: night2.id });
        // Más allá de lo que abre esa noche, no.
        expect((await move(rule.id, week(1), { startMinute: h(26) })).body.code).toBe('OUTSIDE_HOURS');
        expect((await move(rule.id, week(1), { startMinute: 2880 })).status).toBe(400);
      } finally {
        await ds.getRepository(Booking).delete({ clubId: club.id });
        await ds.getRepository(RecurringBooking).delete({ clubId: club.id });
        await courts.delete([night.id, night2.id]);
      }
    });

    it('cambia solo esa fecha, y el job no vuelve a agendar la hora original', async () => {
      const rule = await create();
      const r = await move(rule.id, week(1), { startMinute: h(22), courtId: court2.id });
      expect(r.status).toBe(201);
      expect(dateOf(r.body, week(1))).toMatchObject({
        startsAt: at(week(1), h(22)),
        endsAt: at(week(1), h(23)),
        courtId: court2.id,
        status: 'booked',
        moved: true,
      });
      expect(dateOf(r.body, first)).toMatchObject({ startsAt: at(first, h(21)), moved: false });

      const before = await rows(rule.id);
      await runJob();
      const after = await rows(rule.id);
      expect(after.map((b) => b.startsAt.toISOString())).toEqual(before.map((b) => b.startsAt.toISOString()));
      // Toma el precio de la cancha nueva.
      expect(after.find((b) => b.occurrenceDate === week(1))!.price).toBe(40000);
      // Queda quién la cambió (el encargado logueado); las otras fechas no.
      const staff = await ds.getRepository(User).findOneByOrFail({ email: EMAIL });
      expect(after.find((b) => b.occurrenceDate === week(1))).toMatchObject({ movedByUserId: staff.id });
      expect(after.find((b) => b.occurrenceDate === first)!.movedAt).toBeNull();
    });

    it('devolverla a su horario le saca la marca de movida', async () => {
      const rule = await create();
      await move(rule.id, first, { startMinute: h(19) });
      const r = await move(rule.id, first, { startMinute: h(21) });
      expect(dateOf(r.body, first)).toMatchObject({ startsAt: at(first, h(21)), moved: false });
    });

    it('si la hora nueva está ocupada no cambia nada y dice con qué choca', async () => {
      const rule = await create();
      const other = await create({ startMinute: h(22), customerName: 'Vecinos' });
      const r = await move(rule.id, first, { startMinute: h(22) });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'RECURRING_CLASH', message: expect.stringContaining('Vecinos') });
      expect((await rows(rule.id))[0].startsAt.toISOString()).toBe(at(first, h(21)));

      // Cuando el otro turno fijo saltea esa fecha, el hueco queda libre.
      await post(`${other.id}/skip`, { date: first });
      expect((await move(rule.id, first, { startMinute: h(22) })).status).toBe(201);
      // Y el otro ya no puede volver a agendarla.
      expect((await post(`${other.id}/unskip`, { date: first })).body.code).toBe('RECURRING_CLASH');
    });

    it('mira también las fechas lejanas de otros turnos fijos, que todavía no se agendaron', async () => {
      const rule = await create();
      await create({ startMinute: h(22), customerName: 'Vecinos' });
      expect((await move(rule.id, week(10), { startMinute: h(22) })).body.code).toBe('RECURRING_CLASH');
      const r = await move(rule.id, week(10), { startMinute: h(19) });
      expect(dateOf(r.body, week(10))).toMatchObject({ startsAt: at(week(10), h(19)), moved: true });
    });

    it('una fecha que no se pudo agendar porque chocaba se mueve, y el aviso queda resuelto', async () => {
      const rule = await create();
      const date = week(1);
      const startsAt = localToInstant(date, h(21), TZ);
      await ds.getRepository(Booking).delete({ recurringBookingId: rule.id, occurrenceDate: date });
      await ds.getRepository(RecurringConflict).save({ clubId: club.id, recurringBookingId: rule.id, startsAt });
      const r = await move(rule.id, date, { startMinute: h(20) });
      expect(r.body.upcoming.filter((u: Upcoming) => u.date === date)).toEqual([
        expect.objectContaining({ status: 'booked', moved: true, startsAt: at(date, h(20)) }),
      ]);
      expect(await ds.getRepository(RecurringConflict).countBy({ recurringBookingId: rule.id, resolved: false })).toBe(
        0,
      );
    });

    it('una movida se puede saltear, y al deshacerlo vuelve a la hora movida', async () => {
      const rule = await create();
      await move(rule.id, first, { startMinute: h(19) });
      const skipped = await post(`${rule.id}/skip`, { date: first });
      expect(dateOf(skipped.body, first)!.status).toBe('skipped');
      expect((await move(rule.id, first, { startMinute: h(18) })).body.code).toBe('DATE_SKIPPED');
      const back = await post(`${rule.id}/unskip`, { date: first });
      expect(dateOf(back.body, first)).toMatchObject({ status: 'booked', startsAt: at(first, h(19)), moved: true });
    });

    it('quién la cambió: sin cambios no marca, agendar en su horario de siempre tampoco, editar el fijo sí', async () => {
      const staff = await ds.getRepository(User).findOneByOrFail({ email: EMAIL });
      const rule = await create();
      const row = async (date: string) =>
        ds.getRepository(Booking).findOneBy({ recurringBookingId: rule.id, occurrenceDate: date });
      // Una agendada, "cambiada" a su mismo horario.
      expect((await move(rule.id, first, { startMinute: h(21) })).status).toBe(201);
      expect((await row(first))!.movedAt).toBeNull();
      // Una lejana que el job todavía no agendó, en su horario de siempre: se agenda sin marcar cambio.
      expect(await row(week(8))).toBeNull();
      expect((await move(rule.id, week(8), {})).status).toBe(201);
      expect((await row(week(8)))!.movedAt).toBeNull();
      // Editar el turno fijo conserva las fechas con otro largo (o en otra cancha): quedan con quién lo hizo.
      expect((await patch(rule.id, { durationMinutes: 120 })).status).toBe(200);
      expect(await row(week(1))).toMatchObject({ movedByUserId: staff.id });
      expect((await row(week(1)))!.movedAt).not.toBeNull();
    });

    it('editar el turno fijo no pisa la fecha movida, pero le cambia el cliente', async () => {
      const rule = await create();
      await move(rule.id, week(1), { startMinute: h(19) });
      const r = await patch(rule.id, { startMinute: h(22), customerName: 'Otro', customerPhone: '11 5555-0001' });
      expect(r.status).toBe(200);
      const { upcoming, customer } = r.body.recurringBooking;
      expect(dateOf(r.body.recurringBooking, week(1))).toMatchObject({ startsAt: at(week(1), h(19)), moved: true });
      expect(upcoming.filter((u: Upcoming) => u.date !== week(1)).map((u: Upcoming) => u.startsAt)).toEqual(
        [0, 2, 3].map((n) => at(week(n), h(22))),
      );
      expect((await rows(rule.id)).every((b) => b.customerId === customer.id)).toBe(true);
    });

    it('una movida de un día que ya no le toca sigue agendada y se puede saltear', async () => {
      const rule = await create();
      await move(rule.id, first, { startMinute: h(19) });
      const r = await patch(rule.id, { dayOfWeek: laterDow });
      expect(dateOf(r.body.recurringBooking, first)).toMatchObject({ status: 'booked', moved: true });
      expect((await post(`${rule.id}/skip`, { date: first })).status).toBe(201);
    });

    it('dos movimientos a la vez al mismo hueco: entra uno solo', async () => {
      const a = await create();
      const b = await create({ startMinute: h(18), customerName: 'Vecinos' });
      const both = await Promise.all([a.id, b.id].map((id) => move(id, first, { startMinute: h(15) })));
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    it('una movida cuyo horario de siempre se ocupó no impide editar el turno fijo', async () => {
      const rule = await create();
      await move(rule.id, week(1), { startMinute: h(19) });
      await block(week(1), h(21));
      expect((await patch(rule.id, { durationMinutes: 120 })).status).toBe(200);
      // En las demás fechas sí choca.
      await block(week(2), h(17));
      expect((await patch(rule.id, { startMinute: h(17), durationMinutes: 60 })).body.code).toBe('RECURRING_CLASH');
    });

    it('una movida de un día que ya no le toca se saltea y se puede deshacer', async () => {
      const rule = await create();
      await move(rule.id, first, { startMinute: h(19) });
      await patch(rule.id, { dayOfWeek: laterDow });
      await post(`${rule.id}/skip`, { date: first });
      const r = await post(`${rule.id}/unskip`, { date: first });
      expect(dateOf(r.body, first)).toMatchObject({ status: 'booked', startsAt: at(first, h(19)), moved: true });
    });

    it('mandar lo mismo no le cambia el precio', async () => {
      const rule = await create();
      await ds.getRepository(Booking).update({ recurringBookingId: rule.id, occurrenceDate: first }, { price: 123 });
      await move(rule.id, first, {});
      expect((await rows(rule.id))[0].price).toBe(123);
    });

    it('si se borra la cancha a la que se movió, queda salteada: el job no la vuelve a agendar', async () => {
      const rule = await create();
      const temp = await ds
        .getRepository(Court)
        .save({ clubId: club.id, name: 'Provisoria', sportCode: 'futbol5', slotMinutes: 60 });
      await openAllDay(temp.id, 10000);
      await move(rule.id, first, { courtId: temp.id });
      await app.get(CourtDeletionService).delete(club.id, { userId: staffId, ip: '127.0.0.1' }, temp.id);
      await runJob();
      const [row] = await rows(rule.id);
      expect(row).toMatchObject({
        occurrenceDate: first,
        status: 'cancelled',
        courtId: court1.id,
        cancelledByUserId: staffId,
      });
    });

    it('borrar la cancha no le carga a quien la borra una fecha que ya estaba cancelada', async () => {
      const rule = await create();
      const temp = await ds
        .getRepository(Court)
        .save({ clubId: club.id, name: 'Provisoria 2', sportCode: 'futbol5', slotMinutes: 60 });
      await openAllDay(temp.id, 10000);
      await move(rule.id, first, { courtId: temp.id });
      expect((await post(`${rule.id}/skip`, { date: first })).status).toBe(201);
      // Como las canceladas de antes de guardar el usuario.
      await ds
        .getRepository(Booking)
        .update({ recurringBookingId: rule.id, occurrenceDate: first }, { cancelledByUserId: null });
      const [before] = await rows(rule.id);
      await app.get(CourtDeletionService).delete(club.id, { userId: staffId, ip: '127.0.0.1' }, temp.id);
      const [after] = await rows(rule.id);
      expect(after).toMatchObject({
        courtId: court1.id,
        cancelledAt: before.cancelledAt,
        cancelledBy: 'club',
        cancelledByUserId: null,
      });
    });

    it('mover una fecha sin agendar no se traba con una reserva web del mismo cliente en esa cancha', async () => {
      const rule = await create();
      // La reserva web: primero el cliente, después la cancha.
      let moving!: ReturnType<typeof move>;
      await ds.transaction(async (em) => {
        await em.query('SELECT 1 FROM customers WHERE id = $1 FOR UPDATE', [rule.customer.id]);
        moving = move(rule.id, week(10), { startMinute: h(19) });
        const sent = moving.then((r) => r);
        await new Promise((resolve) => setTimeout(resolve, 400));
        await em.query('SELECT 1 FROM courts WHERE id = $1 FOR UPDATE', [court1.id]);
        void sent;
      });
      expect((await moving).status).toBe(201);
    });

    it('valida la fecha, el horario y la pertenencia', async () => {
      const rule = await create();
      expect((await move(rule.id, later, { startMinute: h(20) })).body.code).toBe('NOT_AN_OCCURRENCE');
      expect((await move(rule.id, 'cualquiera', { startMinute: h(20) })).body.code).toBe('BAD_DATE');
      expect((await move(rule.id, week(-1), { startMinute: h(20) })).status).toBe(422);
      expect((await move(rule.id, first, { startMinute: h(3) })).body.code).toBe('OUTSIDE_HOURS');
      expect((await move(rule.id, first, { durationMinutes: 50 })).body.code).toBe('BAD_RANGE');
      expect((await move(rule.id, first, { courtId: randomUUID() })).status).toBe(404);
      expect((await move(otherRuleId, first, { startMinute: h(19) })).status).toBe(404);
      await post(`${rule.id}/end`);
      expect((await move(rule.id, first, { startMinute: h(20) })).body.code).toBe('NOT_ACTIVE');
    });
  });

  describe('editar desde una fecha', () => {
    it('las fechas anteriores quedan como están y desde esa fecha rige el horario nuevo', async () => {
      const rule = await create();
      await post(`${rule.id}/skip`, { date: week(3) });
      const r = await patch(rule.id, { startMinute: h(22), fromDate: week(2) });
      expect(r.status).toBe(200);
      const created = r.body.recurringBooking as { id: string; startsOn: string; endsOn: null; upcoming: Upcoming[] };
      expect(created.id).not.toBe(rule.id);
      expect(created).toMatchObject({ startsOn: week(2), endsOn: null, customer: { id: rule.customer.id } });
      expect(created.upcoming.map((u) => [u.date, u.startsAt, u.status])).toEqual([
        [week(2), at(week(2), h(22)), 'booked'],
        [week(3), at(week(3), h(22)), 'skipped'],
      ]);
      const all = await list();
      expect(all.find((x) => x.id === rule.id)).toMatchObject({ endsOn: addLocalDays(week(2), -1) });

      // Las dos primeras siguen a las 21, y el job no agenda nada de más.
      await runJob();
      expect((await rows(rule.id)).map((b) => b.startsAt.toISOString())).toEqual([
        at(first, h(21)),
        at(week(1), h(21)),
      ]);
      expect(await rows(created.id)).toHaveLength(2);
    });

    it('reintentar el mismo cambio no lo parte otra vez', async () => {
      const rule = await create();
      await patch(rule.id, { startMinute: h(22), fromDate: week(2) });
      expect((await patch(rule.id, { startMinute: h(22), fromDate: week(2) })).body.code).toBe('NO_DATES');
      expect(await list()).toHaveLength(2);
    });

    it('si choca después de esa fecha, no se parte', async () => {
      const rule = await create();
      await create({ startMinute: h(22), customerName: 'Vecinos', startsOn: week(6) });
      const r = await patch(rule.id, { startMinute: h(22), fromDate: week(2) });
      expect(r.body.code).toBe('RECURRING_CLASH');
      expect(await list()).toHaveLength(2);
      expect(await rows(rule.id)).toHaveLength(4);
    });

    it('desde la próxima fecha y a otro día: es el mismo turno fijo y no agenda nada antes', async () => {
      const rule = await create();
      const dayBefore = addLocalDays(first, -1);
      const r = await patch(rule.id, { dayOfWeek: localDayOfWeek(dayBefore, TZ), fromDate: first });
      expect(r.body.recurringBooking.id).toBe(rule.id);
      expect(r.body.recurringBooking.upcoming[0].date).toBe(addLocalDays(dayBefore, 7));
    });

    it('un turno que ya empezaron a jugar no se cancela al editar', async () => {
      const rule = await create();
      await ds
        .getRepository(Booking)
        .update({ recurringBookingId: rule.id, occurrenceDate: first }, { startedAt: new Date() });
      await patch(rule.id, { startMinute: h(22) });
      const [row] = await rows(rule.id);
      expect(row).toMatchObject({ occurrenceDate: first, status: 'confirmed' });
      expect(row.startsAt.toISOString()).toBe(at(first, h(21)));
    });

    it('una fecha movida anterior a "desde cuándo" no cambia de cliente', async () => {
      const rule = await create();
      await move(rule.id, first, { startMinute: h(19) });
      await patch(rule.id, { customerName: 'Otro', customerPhone: '11 5555-0002', fromDate: week(1) });
      expect((await rows(rule.id))[0]).toMatchObject({ occurrenceDate: first, customerId: rule.customer.id });
    });

    it('la cancha vieja se puede desactivar cuando el turno fijo que se fue de ahí ya terminó', async () => {
      await ds.getRepository(RecurringBooking).save({
        clubId: club.id,
        courtId: court2.id,
        customerId: (await create()).customer.id,
        dayOfWeek: dow,
        startMinute: h(20),
        durationMinutes: 60,
        startsOn: week(-10),
        endsOn: week(-1),
      });
      const rules = await ds.getRepository(PriceRule).findBy({ courtId: court2.id });
      const schedule = [{ days: rules.map((r) => r.dayOfWeek), startMinute: h(9), endMinute: 0, price: 40000 }];
      const dto = { name: 'Cancha 2', sportCode: 'futbol5', slotMinutes: 60, schedule };
      const editor = app.get(CourtEditorService);
      for (const active of [false, true])
        await ds.transaction((em) => editor.update(em, club.id, court2.id, dto, { active, confirmOutside: true }));
    });

    it('valida la fecha', async () => {
      const rule = await create();
      expect((await patch(rule.id, { startMinute: h(22), fromDate: '2026-02-31' })).body.code).toBe('BAD_DATE');
      expect((await patch(rule.id, { startMinute: h(22), fromDate: '2099-01-01' })).body.code).toBe('TOO_FAR');
    });
  });

  describe('vista previa', () => {
    const preview = (id: string, body: object) => post(`${id}/preview`, body);
    const short = (body: { dates: (Upcoming & { clash: string | null })[] }) =>
      body.dates.map((d) => [d.date, d.startsAt, d.status]);

    it('muestra lo que queda igual, lo movido, lo salteado y lo libre, sin guardar nada', async () => {
      const rule = await create();
      await move(rule.id, week(2), { startMinute: h(19) });
      await post(`${rule.id}/skip`, { date: week(3) });
      const before = await rows(rule.id);
      const r = await preview(rule.id, { startMinute: h(22), fromDate: week(2) });
      expect(r.status).toBe(201);
      expect(r.body.problem).toBeNull();
      expect(short(r.body)).toEqual([
        [first, at(first, h(21)), 'unchanged'],
        [week(1), at(week(1), h(21)), 'unchanged'],
        [week(2), at(week(2), h(19)), 'moved'],
        [week(3), at(week(3), h(22)), 'skipped'],
        ...[4, 5, 6, 7].map((n) => [week(n), at(week(n), h(22)), 'free']),
      ]);
      expect(await rows(rule.id)).toEqual(before);
    });

    it('marca la fecha ocupada y dice por quién', async () => {
      const rule = await create();
      await create({ startMinute: h(22), customerName: 'Vecinos', startsOn: week(1), endsOn: week(1) });
      const r = await preview(rule.id, { startMinute: h(22) });
      expect(r.body.problem).toMatchObject({ code: 'RECURRING_CLASH' });
      expect(r.body.dates.filter((d: { status: string }) => d.status === 'clash')).toEqual([
        expect.objectContaining({ date: week(1), clash: expect.stringContaining('Vecinos') }),
      ]);
    });

    it('cambiar solo el precio no avisa de un choque que ya estaba, y se guarda (también desde más adelante)', async () => {
      const rule = await create();
      await block(week(9), h(21));
      expect((await preview(rule.id, { price: 5000 })).body.problem).toBeNull();
      expect((await preview(rule.id, { price: 5000, fromDate: week(2) })).body.problem).toBeNull();
      expect((await patch(rule.id, { price: 5000, fromDate: week(2) })).status).toBe(200);
    });

    it('muestra las fechas agendadas que se cancelan, y son las que cancela al guardar', async () => {
      const rule = await create();
      const change = { dayOfWeek: laterDow, fromDate: first };
      const r = await preview(rule.id, change);
      const cancelled = r.body.dates.filter((d: { status: string }) => d.status === 'cancelled');
      expect(cancelled.map((d: { date: string }) => d.date)).toEqual([first, week(1), week(2), week(3)]);
      expect((await patch(rule.id, change)).body.cancelledCount).toBe(4);
    });

    it('no promete volver a agendar una fecha que ya empezó', async () => {
      const rule = await create();
      await ds
        .getRepository(Booking)
        .update({ recurringBookingId: rule.id, occurrenceDate: first }, { startedAt: new Date() });
      const r = await preview(rule.id, { startMinute: h(22) });
      expect(r.body.dates[0].date).toBe(week(1));
    });

    it('si no le queda ninguna fecha, nombra cuándo termina', async () => {
      const rule = await create({ endsOn: first });
      const r = await preview(rule.id, { dayOfWeek: laterDow });
      expect(r.body).toMatchObject({ dates: [{ date: first, status: 'cancelled' }], problem: { code: 'NO_DATES' } });
      expect(r.body.problem.message).toContain('termina el');
    });

    it('no muestra turnos fijos de otro club', async () => {
      expect((await preview(otherRuleId, { startMinute: h(22) })).status).toBe(404);
    });

    it('no muestra quién ocupa una cancha de otro club', async () => {
      const rule = await create();
      // A las 20 la ocupa el turno fijo de "Ajeno".
      const r = await preview(rule.id, { courtId: otherCourtId, startMinute: h(20) });
      expect(r.status).toBe(404);
      expect(JSON.stringify(r.body)).not.toContain('Ajeno');
    });
  });
});
