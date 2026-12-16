/**
 * Cambiar un turno (día, hora, duración o cancha) sin cancelarlo: sigue siendo la misma reserva y respeta las mismas
 * reglas que un turno cargado a mano. Contra Postgres real: la constraint es la que frena los solapamientos.
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { BookingMoverService } from '@/bookings/booking-mover.service';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { PanelBookingViewsService } from '@/bookings/panel-booking-views.service';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const SLUGS = ['test-int-booking-move', 'test-int-booking-move-otro'];
const EMAIL = 'lucia@test-int-booking-move.test';

describe('Cambiar un turno desde el panel', () => {
  let app: INestApplication;
  let ds: DataSource;
  let mover: BookingMoverService;
  let club: Club;
  let other: Club;
  let c1: Court;
  let c2: Court;
  let closed: Court;
  let customer: Customer;
  let staff: User;
  // "Ahora" fijo: lunes 30/11/2026 20:00. C1 abre de 9 a 23: $30.000 hasta las 18 y $40.000 después.
  const now = new Date('2026-11-30T20:00:00-03:00');
  const at = (date: string, hour: number) => localToInstant(date, hour * 60, TZ);
  const TUE = '2026-12-01';
  const THU = '2026-12-03';

  const booking = (over: Partial<Booking> = {}) =>
    ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: c1.id,
      customerId: customer.id,
      startsAt: at(TUE, 20),
      endsAt: at(TUE, 21),
      price: 40000,
      kind: 'booking',
      source: 'web',
      status: 'confirmed',
      code: `MV-${Math.random().toString(36).slice(2, 8)}`,
      ...over,
    } as Partial<Booking>);
  const move = (b: Booking, courtId: string, date: string, hour: number, minutes = 60, when = now) =>
    mover.move(
      club,
      staff.id,
      b.id,
      { courtId, startsAt: at(date, hour), endsAt: new Date(at(date, hour).getTime() + minutes * 60_000) },
      when,
    );
  const rejects = (p: Promise<unknown>, code: string, statusCode: number) =>
    expect(p).rejects.toMatchObject({ response: { code, statusCode } });

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    mover = app.get(BookingMoverService);
    const clubs = ds.getRepository(Club);
    for (const slug of SLUGS) await clubs.delete({ slug });
    club = await clubs.save({ name: 'Club Mover Turno', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    const courts = ds.getRepository(Court);
    c1 = await courts.save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    c2 = await courts.save({ clubId: club.id, name: 'C2', sportCode: 'futbol5', slotMinutes: 60 });
    closed = await courts.save({
      clubId: club.id,
      name: 'Vieja',
      sportCode: 'futbol5',
      slotMinutes: 60,
      active: false,
    });
    const days = [0, 1, 2, 3, 4, 5, 6];
    await ds
      .getRepository(PriceRule)
      .save([
        ...days.map((d) => ({ courtId: c1.id, dayOfWeek: d, startMinute: 9 * 60, endMinute: 18 * 60, price: 30000 })),
        ...days.map((d) => ({ courtId: c1.id, dayOfWeek: d, startMinute: 18 * 60, endMinute: 23 * 60, price: 40000 })),
        ...days.map((d) => ({ courtId: c2.id, dayOfWeek: d, startMinute: 9 * 60, endMinute: 23 * 60, price: 45000 })),
        ...days.map((d) => ({ courtId: closed.id, dayOfWeek: d, startMinute: 9 * 60, endMinute: 23 * 60, price: 1 })),
      ]);
    customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Juan Mover', phoneE164: '+5491164000123' });
    await ds.getRepository(User).delete({ email: EMAIL });
    staff = await ds.getRepository(User).save({ email: EMAIL, name: 'Lucía', passwordHash: null });
  });

  afterEach(async () => {
    await ds.getRepository(Booking).delete({ clubId: club.id });
    await ds.getRepository(RecurringBooking).delete({ clubId: club.id });
  });

  afterAll(async () => {
    for (const slug of SLUGS) await ds.getRepository(Club).delete({ slug });
    await ds.getRepository(User).delete({ email: EMAIL });
    await app.close();
  });

  it('pasa al jueves en otra cancha: misma reserva, mismo código y el precio de la franja nueva', async () => {
    const b = await booking();
    const moved = await move(b, c2.id, THU, 22, 60);
    expect(moved).toMatchObject({ id: b.id, code: b.code, customerId: customer.id, status: 'confirmed' });
    expect(moved.courtId).toBe(c2.id);
    expect(moved.startsAt.toISOString()).toBe(at(THU, 22).toISOString());
    expect(moved.price).toBe(45000);
    expect(await ds.getRepository(Booking).countBy({ clubId: club.id })).toBe(1);
  });

  it('guarda quién lo cambió y cuándo, y el panel lo muestra con su nombre', async () => {
    const b = await booking();
    expect((await app.get(PanelBookingViewsService).of(club, [b]))[0].lastMove).toBeNull();
    const moved = await move(b, c1.id, THU, 21);
    expect(moved).toMatchObject({ movedByUserId: staff.id, movedAt: now });
    const [view] = await app.get(PanelBookingViewsService).of(club, [moved]);
    expect(view.lastMove).toEqual({ at: now.toISOString(), byName: 'Lucía' });
  });

  it('sin cambios no cuenta como cambio', async () => {
    const b = await booking();
    expect((await move(b, c1.id, TUE, 20)).movedAt).toBeNull();
  });

  it('de las 20 a las 10 baja al precio de la mañana', async () => {
    const b = await booking();
    expect((await move(b, c1.id, TUE, 10)).price).toBe(30000);
  });

  it('un precio que el encargado puso a mano se mantiene', async () => {
    const b = await booking({ price: 25000, source: 'manual' });
    expect((await move(b, c1.id, TUE, 10)).price).toBe(25000);
  });

  it('una web con el precio viejo de la franja (el club la subió después) pasa al precio de la franja nueva', async () => {
    const b = await booking({ price: 38000, source: 'web' });
    expect((await move(b, c1.id, TUE, 10)).price).toBe(30000);
  });

  it('sin cambios devuelve la misma reserva y no toca el precio', async () => {
    const b = await booking({ price: 25000, source: 'manual' });
    const same = await move(b, c1.id, TUE, 20);
    expect(same).toMatchObject({ id: b.id, price: 25000, courtId: c1.id });
    expect(same.startsAt.toISOString()).toBe(b.startsAt.toISOString());
  });

  it('se puede estirar sobre su propio horario (no se tapa a sí misma)', async () => {
    const b = await booking();
    const moved = await move(b, c1.id, TUE, 20, 90);
    expect(moved.endsAt.toISOString()).toBe(new Date(at(TUE, 20).getTime() + 90 * 60_000).toISOString());
  });

  it('nunca se pisa con otro turno; pegado sí', async () => {
    const b = await booking();
    await booking({ startsAt: at(TUE, 22), endsAt: at(TUE, 23), customerId: null, kind: 'block', code: null });
    await rejects(move(b, c1.id, TUE, 21, 90), 'SLOT_TAKEN', 409);
    await expect(move(b, c1.id, TUE, 21, 60)).resolves.toMatchObject({ id: b.id });
  });

  it('dos cambios al mismo horario a la vez: entra uno solo', async () => {
    const a = await booking();
    const b = await booking({ startsAt: at(TUE, 18), endsAt: at(TUE, 19) });
    const results = await Promise.allSettled([move(a, c2.id, THU, 21), move(b, c2.id, THU, 21)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { response: { code: 'SLOT_TAKEN' } },
    });
  });

  it('fuera del horario de la cancha, no', async () => {
    const b = await booking();
    await rejects(move(b, c1.id, TUE, 22, 90), 'OUTSIDE_HOURS', 422);
    await rejects(move(b, c1.id, TUE, 7), 'OUTSIDE_HOURS', 422);
  });

  it('a una hora que ya pasó, no', async () => {
    const b = await booking();
    await rejects(move(b, c1.id, '2026-11-30', 19), 'PAST_DATE', 422);
  });

  it('un turno que ya empezó no se cambia', async () => {
    const started = await booking({ startedAt: now });
    await rejects(move(started, c1.id, THU, 20), 'ALREADY_STARTED', 409);
    const past = await booking({ startsAt: at('2026-11-30', 19), endsAt: at('2026-11-30', 21) });
    await rejects(move(past, c1.id, THU, 20), 'ALREADY_STARTED', 409);
  });

  it('ni un bloqueo, ni uno cancelado o pendiente, ni una fecha de un turno fijo', async () => {
    const block = await booking({ kind: 'block', customerId: null, code: null, blockReason: 'Lluvia' });
    await rejects(move(block, c1.id, THU, 20), 'NOT_A_BOOKING', 400);
    const cancelled = await booking({ status: 'cancelled', startsAt: at(TUE, 10), endsAt: at(TUE, 11) });
    await rejects(move(cancelled, c1.id, THU, 20), 'NOT_ACTIVE', 409);
    const pending = await booking({ status: 'pending_approval', startsAt: at(TUE, 11), endsAt: at(TUE, 12) });
    await rejects(move(pending, c1.id, THU, 20), 'NOT_ACTIVE', 409);
    const rule = await ds.getRepository(RecurringBooking).save({
      clubId: club.id,
      courtId: c1.id,
      customerId: customer.id,
      dayOfWeek: 2,
      startMinute: 12 * 60,
      durationMinutes: 60,
      startsOn: TUE,
    } as Partial<RecurringBooking>);
    const occ = await booking({
      source: 'recurring',
      recurringBookingId: rule.id,
      occurrenceDate: TUE,
      startsAt: at(TUE, 12),
      endsAt: at(TUE, 13),
    });
    await rejects(move(occ, c1.id, THU, 20), 'IS_RECURRING', 409);
  });

  it('no se pisa con una fecha de un turno fijo que todavía no se agendó', async () => {
    const b = await booking();
    await ds.getRepository(RecurringBooking).save({
      clubId: club.id,
      courtId: c1.id,
      customerId: customer.id,
      label: 'Los del jueves',
      dayOfWeek: 4,
      startMinute: 21 * 60,
      durationMinutes: 60,
      startsOn: TUE,
    } as Partial<RecurringBooking>);
    await expect(move(b, c1.id, THU, 21)).rejects.toMatchObject({
      response: { code: 'RECURRING_CLASH', statusCode: 409, message: expect.stringContaining('Los del jueves') },
    });
  });

  it('a una cancha desactivada o de otro club, no; un turno de otro club no se encuentra', async () => {
    const b = await booking();
    await rejects(move(b, closed.id, THU, 20), 'COURT_INACTIVE', 422);
    const foreign = await ds
      .getRepository(Court)
      .save({ clubId: other.id, name: 'Ajena', sportCode: 'futbol5', slotMinutes: 60 });
    await rejects(move(b, foreign.id, THU, 20), 'NOT_FOUND', 404);
    await expect(
      mover.move(other, staff.id, b.id, { courtId: c1.id, startsAt: at(THU, 20), endsAt: at(THU, 21) }, now),
    ).rejects.toMatchObject({ response: { code: 'NOT_FOUND', statusCode: 404 } });
  });

  it('duración que no es múltiplo de 15, no', async () => {
    const b = await booking();
    await rejects(move(b, c1.id, THU, 20, 50), 'BAD_RANGE', 400);
  });
});
