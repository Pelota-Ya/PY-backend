/**
 * "Bloquear varios" (lluvia, feriado, vacaciones): bloquea varias canchas y días de una vez, cancela solo los turnos
 * que el encargado vio en la vista previa, respeta lo que ya está bloqueado o se está jugando, y se quita en grupo.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, Like } from 'typeorm';
import { AppModule } from '@/app.module';
import { AvailabilityService } from '@/availability/availability.service';
import { localToInstant } from '@/availability/core/local-time';
import { type BlockRangeInput, BlockRangeService } from '@/bookings/block-range.service';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { RecurringBookingsService } from '@/recurring-bookings/recurring-bookings.service';
import { RecurringConflict } from '@/recurring-bookings/recurring-conflict.entity';
import { RecurringMaterializerService } from '@/recurring-bookings/recurring-materializer.service';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const SLUGS = ['test-int-block-range', 'test-int-block-range-otro'];
const PASSWORD = 'una-clave-de-prueba';
const DOMAIN = '@test-block-range.test';

describe('Bloquear varios', () => {
  let app: INestApplication;
  let ds: DataSource;
  let service: BlockRangeService;
  let club: Club;
  let other: Club;
  let c1: Court;
  let c2: Court;
  let customer: Customer;
  let staffId: string;
  const cookies: Record<string, string> = {};
  // "Ahora" fijo: lunes 30/11/2026 20:00. Las canchas abren todos los días de 9 a 23.
  const now = new Date('2026-11-30T20:00:00-03:00');
  const SAT = '2026-12-05';
  const at = (date: string, hhmm: string) =>
    localToInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);
  let seq = 0;
  const put = (court: Court, date: string, from: string, to: string, kind: 'booking' | 'block' = 'booking') =>
    ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: kind === 'block' ? null : customer.id,
      startsAt: at(date, from),
      endsAt: at(date, to),
      kind,
      source: kind === 'block' ? 'manual' : 'web',
      status: 'confirmed',
      code: kind === 'block' ? null : `BR${++seq}`,
      blockReason: kind === 'block' ? 'Torneo' : null,
    } as Partial<Booking>);
  const spec = (over: Partial<BlockRangeInput> = {}): BlockRangeInput => ({
    courtIds: [c1.id, c2.id],
    fromDate: SAT,
    toDate: SAT,
    allDay: true,
    reason: 'Lluvia',
    ...over,
  });
  const status = async (id: string) => (await ds.getRepository(Booking).findOneByOrFail({ id })).status;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    service = app.get(BlockRangeService);
    await clean();

    const clubs = ds.getRepository(Club);
    club = await clubs.save({ name: 'Club Lluvia', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro Club', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    [c1, c2] = await ds.getRepository(Court).save([
      { clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 },
      { clubId: club.id, name: 'C2', sportCode: 'futbol5', slotMinutes: 60 },
    ]);
    await ds.getRepository(PriceRule).save(
      [c1, c2].flatMap((c) =>
        [0, 1, 2, 3, 4, 5, 6].map((d) => ({
          courtId: c.id,
          dayOfWeek: d,
          startMinute: 9 * 60,
          endMinute: 23 * 60,
          price: 30000,
        })),
      ),
    );
    customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Jugador Lluvia', phoneE164: '+5491164000099' });
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const [who, c, role] of [
      ['staff', club, 'staff'],
      ['otro-owner', other, 'owner'],
    ] as const) {
      const user = await ds.getRepository(User).save({ email: `${who}${DOMAIN}`, name: who, passwordHash });
      if (who === 'staff') staffId = user.id;
      await ds.getRepository(ClubMember).save({ clubId: c.id, userId: user.id, role });
      const r = await http()
        .post('/auth/login')
        .send({ email: `${who}${DOMAIN}`, password: PASSWORD });
      cookies[who] = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
    }
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  async function clean() {
    await ds.getRepository(Club).delete(SLUGS.map((slug) => ({ slug })));
    await ds.getRepository(User).delete({ email: Like(`%${DOMAIN}`) });
  }

  beforeEach(async () => {
    await ds.getRepository(Booking).delete({ clubId: club.id });
    await ds.getRepository(RecurringBooking).delete({ clubId: club.id });
  });

  it('la vista previa muestra los turnos que se cancelan y no guarda nada', async () => {
    const turno = await put(c1, SAT, '20:00', '21:00');
    await put(c2, SAT, '10:00', '12:00', 'block');
    const p = await service.preview(club, spec(), now);
    expect(p.affected.map((b) => b.id)).toEqual([turno.id]);
    // C1 entero; C2 partido alrededor del bloqueo que ya estaba (9–10 y 12–23).
    expect(p.blocks).toBe(3);
    expect(p).toMatchObject({ fromDate: SAT, toDate: SAT, recurring: [] });
    expect(await ds.getRepository(Booking).countBy({ clubId: club.id })).toBe(2);
  });

  it('avisa qué turnos fijos quedan tapados en fechas sin agendar, y bloquear se puede igual', async () => {
    // Sábados 21:00 en C1. De las fechas del rango, una está agendada y otra salteada.
    const rule = await ds.getRepository(RecurringBooking).save({
      clubId: club.id,
      courtId: c1.id,
      customerId: customer.id,
      label: 'Los del sábado',
      dayOfWeek: 6,
      startMinute: 21 * 60,
      durationMinutes: 60,
      startsOn: SAT,
    });
    const [agendada, salteada] = ['2027-01-02', '2027-01-09'];
    const turno = await put(c1, agendada, '21:00', '22:00');
    await ds
      .getRepository(Booking)
      .update({ id: turno.id }, { recurringBookingId: rule.id, occurrenceDate: agendada, source: 'recurring' });
    const skipped = await put(c1, salteada, '21:00', '22:00');
    await ds
      .getRepository(Booking)
      .update(
        { id: skipped.id },
        { recurringBookingId: rule.id, occurrenceDate: salteada, source: 'recurring', status: 'cancelled' },
      );

    const range = spec({ fromDate: agendada, toDate: '2027-01-24' });
    const p = await service.preview(club, range, now);
    expect(p.affected.map((b) => b.id)).toEqual([turno.id]);
    expect(p.recurring).toEqual([
      {
        recurringBookingId: rule.id,
        courtId: c1.id,
        label: 'Los del sábado',
        customerName: 'Jugador Lluvia',
        startMinute: 21 * 60,
        durationMinutes: 60,
        dates: ['2027-01-16', '2027-01-23'],
      },
    ]);
    expect((await service.preview(club, { ...range, courtIds: [c2.id] }, now)).recurring).toEqual([]);
    await expect(service.create(club, null, range, [turno.id], now)).resolves.toMatchObject({ created: 46 });
  });

  it('un bloqueo de un mes no llena el panel de conflictos, y al quitarlo las fechas se agendan', async () => {
    // Martes a las 19 y a las 20 en C1 (bloqueada todo enero) y a las 19 en C2 (abierta).
    const rule = (court: Court, hour: number) =>
      ds.getRepository(RecurringBooking).save({
        clubId: club.id,
        courtId: court.id,
        customerId: customer.id,
        label: `${court.name} ${hour}`,
        dayOfWeek: 2,
        startMinute: hour * 60,
        durationMinutes: 60,
        startsOn: '2027-01-01',
      });
    const [a, b, open] = [await rule(c1, 19), await rule(c1, 20), await rule(c2, 19)];
    const vacaciones = spec({ courtIds: [c1.id], fromDate: '2027-01-01', toDate: '2027-01-31' });
    const { groupId } = await service.create(club, null, vacaciones, [], now);
    const job = app.get(RecurringMaterializerService);
    const panel = app.get(RecurringBookingsService);
    const conflicts = ds.getRepository(RecurringConflict);
    const statuses = async (id: string, when: Date) =>
      (await panel.one(club, id, when)).upcoming.map((u) => `${u.date} ${u.status}`);
    const jan = ['2027-01-05', '2027-01-12', '2027-01-19', '2027-01-26'];

    // Se ven tapadas desde que se bloquea, antes de que llegue el job.
    expect(await statuses(a.id, now)).toEqual(jan.map((d) => `${d} blocked`));

    // Un aviso guardado antes de este cambio se va solo; el choque con una reserva real se sigue avisando.
    await conflicts.save({ clubId: club.id, recurringBookingId: a.id, startsAt: at(jan[1], '19:00') });
    await put(c2, jan[0], '19:00', '20:00');
    const night = new Date('2027-01-02T04:00:00-03:00');
    const first = await job.materialize(night, { clubId: club.id });
    expect(first).toMatchObject({ created: 3, blocked: 8, failedRules: [] });
    expect(first.conflicts).toEqual([{ recurringBookingId: open.id, date: jan[0] }]);
    expect((await conflicts.findBy({ clubId: club.id })).map((c) => c.recurringBookingId)).toEqual([open.id]);
    expect(await statuses(b.id, night)).toEqual(jan.map((d) => `${d} blocked`));
    expect((await statuses(open.id, night))[0]).toBe(`${jan[0]} conflict`);

    await service.removeGroup(club, staffId, groupId, night);
    expect(await job.materialize(night, { clubId: club.id })).toMatchObject({ created: 8, blocked: 0 });
    expect(await statuses(a.id, night)).toEqual(jan.map((d) => `${d} booked`));
  });

  it('bloquea y cancela los turnos confirmados; la web del jugador ya no ofrece ese día', async () => {
    const turno = await put(c1, SAT, '20:00', '21:00');
    const r = await service.create(club, null, spec(), [turno.id], now);
    expect(r.created).toBe(2);
    expect(r.cancelled.map((b) => b.id)).toEqual([turno.id]);
    expect(await ds.getRepository(Booking).findOneByOrFail({ id: turno.id })).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'club',
    });
    const blocks = await ds.getRepository(Booking).findBy({ clubId: club.id, kind: 'block' });
    expect(blocks.every((b) => b.blockGroupId === r.groupId && b.blockReason === 'Lluvia')).toBe(true);

    const courts = await app.get(AvailabilityService).day(club, SAT, { now });
    expect(courts.flatMap((c) => c.slots).filter((s) => s.available)).toEqual([]);
  });

  it('si entró un turno después de la vista previa no guarda nada', async () => {
    await service.preview(club, spec(), now);
    const nuevo = await put(c2, SAT, '18:00', '19:00');
    await expect(service.create(club, null, spec(), [], now)).rejects.toMatchObject({
      response: { code: 'BLOCK_PREVIEW_STALE', statusCode: 409 },
    });
    expect(await status(nuevo.id)).toBe('confirmed');
    expect(await ds.getRepository(Booking).countBy({ clubId: club.id, kind: 'block' })).toBe(0);
  });

  it('hoy: no cancela lo que ya se está jugando y arranca después de eso', async () => {
    const jugando = await put(c1, '2026-11-30', '19:30', '20:30');
    const despues = await put(c1, '2026-11-30', '21:00', '22:00');
    const p = await service.preview(
      club,
      spec({ courtIds: [c1.id], fromDate: '2026-11-30', toDate: '2026-11-30' }),
      now,
    );
    expect(p.affected.map((b) => b.id)).toEqual([despues.id]);
    await service.create(
      club,
      null,
      spec({ courtIds: [c1.id], fromDate: '2026-11-30', toDate: '2026-11-30' }),
      [despues.id],
      now,
    );
    expect(await status(jugando.id)).toBe('confirmed');
    const [block] = await ds.getRepository(Booking).findBy({ clubId: club.id, kind: 'block' });
    expect([block.startsAt, block.endsAt]).toEqual([at('2026-11-30', '20:30'), at('2026-11-30', '23:00')]);
  });

  it('con horario y varios días: una ventana por cancha y por día', async () => {
    const r = await service.create(
      club,
      null,
      spec({ toDate: '2026-12-07', allDay: false, startTime: '18:00', endTime: '23:00' }),
      [],
      now,
    );
    expect(r.created).toBe(6);
  });

  it('se quita el grupo entero; los turnos cancelados no vuelven', async () => {
    const turno = await put(c1, SAT, '20:00', '21:00');
    const r = await service.create(club, staffId, spec({ toDate: '2026-12-06' }), [turno.id], now);
    expect(await service.group(club, r.groupId)).toMatchObject({
      reason: 'Lluvia',
      fromDate: SAT,
      toDate: '2026-12-06',
      blocks: 4,
    });
    expect(await service.removeGroup(club, staffId, r.groupId, now)).toEqual({ removed: 4 });
    // El turno que tapó el bloqueo y los 4 bloqueos quitados dicen quién fue.
    expect(await ds.getRepository(Booking).countBy({ clubId: club.id, cancelledByUserId: staffId })).toBe(5);
    expect(await ds.getRepository(Booking).countBy({ clubId: club.id, kind: 'block', status: 'confirmed' })).toBe(0);
    expect(await status(turno.id)).toBe('cancelled');
    await expect(service.group(club, r.groupId)).rejects.toMatchObject({ response: { statusCode: 404 } });
  });

  it('rechaza rangos inválidos, días pasados y horarios en que la cancha está cerrada', async () => {
    const code = (over: Partial<BlockRangeInput>) =>
      service.preview(club, spec(over), now).catch((e: { response: { code: string } }) => e.response.code);
    expect(await code({ toDate: '2026-12-04' })).toBe('BAD_RANGE');
    expect(await code({ toDate: '2027-02-28' })).toBe('BAD_RANGE');
    expect(await code({ fromDate: '2026-11-29' })).toBe('PAST_DATE');
    expect(await code({ allDay: false, startTime: '06:00', endTime: '08:00' })).toBe('NOTHING_TO_BLOCK');
  });

  it('si un turno web entra entre la lectura y el guardado (choque en la base), no queda nada a medias', async () => {
    const turno = await put(c1, SAT, '20:00', '21:00');
    const svc = service as unknown as { plan: (...args: unknown[]) => Promise<unknown> };
    const original = svc.plan.bind(service);
    let intruso: Booking | undefined;
    const spy = jest.spyOn(svc, 'plan').mockImplementationOnce(async (...args: unknown[]) => {
      const p = await original(...args);
      // Otra conexión: un jugador reserva C2 justo después de que se leyó lo que había.
      intruso = await put(c2, SAT, '18:00', '19:00');
      return p;
    });
    await expect(service.create(club, null, spec(), [turno.id], now)).rejects.toMatchObject({
      response: { code: 'BLOCK_PREVIEW_STALE', statusCode: 409 },
    });
    spy.mockRestore();
    expect(await status(turno.id)).toBe('confirmed');
    expect(await status(intruso!.id)).toBe('confirmed');
    expect(await ds.getRepository(Booking).countBy({ clubId: club.id, kind: 'block' })).toBe(0);
  });

  it('si movieron un turno entre la lectura y el guardado, no se cancela en su lugar nuevo', async () => {
    const turno = await put(c1, SAT, '20:00', '21:00');
    const svc = service as unknown as { plan: (...args: unknown[]) => Promise<unknown> };
    const original = svc.plan.bind(service);
    const spy = jest.spyOn(svc, 'plan').mockImplementationOnce(async (...args: unknown[]) => {
      const p = await original(...args);
      // Desde otra conexión lo pasan a otro día, que el encargado no está bloqueando.
      await ds
        .getRepository(Booking)
        .update({ id: turno.id }, { startsAt: at('2026-12-08', '20:00'), endsAt: at('2026-12-08', '21:00') });
      return p;
    });
    await expect(service.create(club, null, spec(), [turno.id], now)).rejects.toMatchObject({
      response: { code: 'BLOCK_PREVIEW_STALE' },
    });
    spy.mockRestore();
    expect(await status(turno.id)).toBe('confirmed');
    expect(await ds.getRepository(Booking).countBy({ clubId: club.id, kind: 'block' })).toBe(0);
  });

  it('una cancha de otro club en el pedido da 404', async () => {
    const ajena = await ds
      .getRepository(Court)
      .save({ clubId: other.id, name: 'Ajena', sportCode: 'futbol5', slotMinutes: 60 });
    await expect(service.preview(club, spec({ courtIds: [c1.id, ajena.id] }), now)).rejects.toMatchObject({
      response: { statusCode: 404 },
    });
  });

  it('quitar el grupo corta el bloqueo en curso (queda como historial) y quita los que no empezaron', async () => {
    const today = '2026-11-30';
    const r = await service.create(
      club,
      null,
      spec({ courtIds: [c1.id], fromDate: today, toDate: '2026-12-01' }),
      [],
      at(today, '10:00'),
    );
    expect(r.created).toBe(2);
    expect(await service.removeGroup(club, staffId, r.groupId, at(today, '14:05'))).toEqual({ removed: 2 });
    const rows = await ds
      .getRepository(Booking)
      .find({ where: { blockGroupId: r.groupId }, order: { startsAt: 'ASC' } });
    expect(rows.map((b) => [b.status, b.startsAt, b.endsAt])).toEqual([
      ['confirmed', at(today, '10:00'), at(today, '14:15')],
      ['cancelled', at('2026-12-01', '09:00'), at('2026-12-01', '23:00')],
    ]);
  });

  it('por HTTP: el staff puede, otro club no ve nada y los datos se validan', async () => {
    const path = `/clubs/${club.id}/blocks`;
    const body = { courtIds: [c1.id], fromDate: '2027-03-06', toDate: '2027-03-06', allDay: true, reason: 'Lluvia' };
    const preview = await http().post(`${path}/preview`).set('Cookie', cookies.staff).send(body);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ blocks: 1, affected: [] });

    const created = await http()
      .post(path)
      .set('Cookie', cookies.staff)
      .send({ ...body, confirmCancelIds: [] });
    expect(created.status).toBe(201);
    expect((await http().get(`${path}/${created.body.groupId}`).set('Cookie', cookies.staff)).body).toMatchObject({
      courtIds: [c1.id],
    });

    expect((await http().post(`${path}/preview`).set('Cookie', cookies['otro-owner']).send(body)).status).toBe(404);
    expect(
      (await http().post(`${path}/${created.body.groupId}/remove`).set('Cookie', cookies['otro-owner'])).status,
    ).toBe(404);
    const bad = await http()
      .post(`${path}/preview`)
      .set('Cookie', cookies.staff)
      .send({ ...body, allDay: false });
    expect(bad.status).toBe(400);

    const removed = await http().post(`${path}/${created.body.groupId}/remove`).set('Cookie', cookies.staff);
    expect(removed.body).toEqual({ removed: 1 });
  });
});
