/**
 * Cobro de cada turno: anotar (todo, una parte, otro monto), anular, qué falta cobrar y quién puede. Por HTTP, con login.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { TurnPaymentsService } from '@/payments/turn-payments.service';
import { User } from '@/users/user.entity';

const PASSWORD = 'una-clave-de-prueba';
const mail = (who: string) => `${who}@test-turn-payments.test`;
const SLUGS = ['test-turn-payments', 'test-turn-payments-otro'];
const WHO = ['staff', 'otro'];
const HOUR = 3600_000;

describe('Cobro de los turnos', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let court: Court;
  let customer: Customer;
  const cookies: Record<string, string> = {};
  let slot = 0;

  const http = () => request(app.getHttpServer());
  const as = (r: request.Test, who = 'staff') => r.set('Cookie', cookies[who]);
  const url = (b: Booking, rest = 'payments') => `/clubs/${club.id}/bookings/${b.id}/${rest}`;
  const pay = (b: Booking, body: object, who = 'staff') => as(http().post(url(b)), who).send({ expectedPaid: 0, ...body });
  const pending = async (q = '') => (await as(http().get(`/clubs/${club.id}/payments/pending${q}`)).expect(200)).body;

  /** Turno terminado hace unas horas, cada uno en su horario. */
  const book = (patch: Partial<Booking> = {}) => {
    const startsAt = new Date(Date.now() - (2 + slot++) * HOUR);
    return ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: customer.id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + HOUR),
      source: 'manual',
      status: 'completed',
      price: 38000,
      ...patch,
    } as Booking);
  };
  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: In(WHO.map(mail)) });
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
    const paymentsSince = new Date(Date.now() - 60 * 24 * HOUR);
    const clubs = await ds
      .getRepository(Club)
      .save(SLUGS.map((slug) => ({ slug, name: slug, address: 'Calle 1', city: 'Pueblo', paymentsSince }) as Club));
    club = clubs[0];
    court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 } as Court);
    customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Los del viernes', phoneE164: '+5491123456789' } as Customer);
    for (const [i, who] of WHO.entries()) {
      const u = await ds
        .getRepository(User)
        .save({ email: mail(who), name: `Caro ${who}`, passwordHash: await bcrypt.hash(PASSWORD, 4) } as User);
      await ds.getRepository(ClubMember).save({ clubId: clubs[i].id, userId: u.id, role: 'staff' } as ClubMember);
      const r = await http()
        .post('/auth/login')
        .send({ email: mail(who), password: PASSWORD })
        .expect(200);
      cookies[who] = (r.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]).join('; ');
    }
  });

  afterEach(() => ds.getRepository(Booking).delete({ clubId: club.id }));

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('anota una parte, después otra, y el último pago completa justo lo que falta', async () => {
    const b = await book();
    const first = (await pay(b, { method: 'transfer', players: 3 }).expect(201)).body;
    expect(first.amount).toBe(11400);
    expect(first.booking).toMatchObject({
      paymentStatus: 'partial',
      players: 10,
      usualPlayers: 10,
      paidAmount: 11400,
      paidPlayers: 3,
      dueAmount: 26600,
      playersLeft: 7,
      payments: [{ amount: 11400, method: 'transfer', players: 3, byName: 'Caro staff', voided: null }],
    });
    const last = (await pay(b, { method: 'cash', players: 7, expectedPaid: 11400 }).expect(201)).body;
    expect(last.booking).toMatchObject({ paymentStatus: 'paid', paidAmount: 38000, dueAmount: 0, playerAmounts: [] });
    expect((await pending()).count).toBe(0);
  });

  it('anular devuelve la deuda y el pago queda en el historial', async () => {
    const b = await book();
    const { paymentId } = (await pay(b, { method: 'cash', players: 10 }).expect(201)).body;
    for (let i = 0; i < 2; i++) {
      const { body } = await as(http().delete(url(b, `payments/${paymentId}`))).expect(200);
      expect(body).toMatchObject({ paymentStatus: 'unpaid', paidAmount: 0, dueAmount: 38000 });
      expect(body.payments).toHaveLength(1);
      expect(body.payments[0].voided.byName).toBe('Caro staff');
    }
  });

  it('otro monto: acepta de más, y cambiar cuántos juegan cambia la parte', async () => {
    const b = await book({ price: 18000 });
    const { body } = await as(http().patch(url(b, 'players')))
      .send({ players: 5 })
      .expect(200);
    expect(body).toMatchObject({ players: 5, usualPlayers: 10, playerAmounts: [3600, 7200, 10800, 14400, 18000] });
    const r = await pay(b, { method: 'cash', players: 5, amount: 20000 }).expect(201);
    expect(r.body.booking).toMatchObject({ paymentStatus: 'paid', paidAmount: 20000, dueAmount: 0 });
  });

  it.each([
    ['a todos', { players: 10 }],
    ['a la mitad', { players: 5 }],
    ['otro monto', { players: 5, amount: 20000 }],
  ])('dos encargados que cobran a la vez (%s): se anota una sola vez', async (_, body) => {
    const b = await book();
    const results = await Promise.all([1, 2].map(() => pay(b, { method: 'cash', ...body })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe('PAYMENT_CHANGED');
  });

  it('no se cobran bloqueos, cancelados, "no vino" ni turnos de antes de que existiera el cobro', async () => {
    const list = [
      await book({ kind: 'block', status: 'confirmed', price: null, customerId: null }),
      await book({ status: 'cancelled' }),
      await book({ status: 'no_show' }),
      await book({ startsAt: new Date(Date.now() - 61 * 24 * HOUR), endsAt: new Date(Date.now() - 1463 * HOUR) }),
    ];
    for (const b of list) {
      const r = await pay(b, { method: 'cash', players: 1, amount: 100 }).expect(409);
      expect(r.body.code).toBe('NOT_CHARGEABLE');
    }
    expect((await pending()).count).toBe(0);
  });

  it('otro club no puede anotar, anular ni ver; y un pago no se anula desde otro turno', async () => {
    const b = await book();
    const b2 = await book();
    const { paymentId } = (await pay(b, { method: 'cash', players: 1 }).expect(201)).body;
    await pay(b, { method: 'cash', players: 1 }, 'otro').expect(404);
    await as(http().delete(url(b, `payments/${paymentId}`)), 'otro').expect(404);
    await as(http().get(`/clubs/${club.id}/payments/pending`), 'otro').expect(404);
    await as(http().delete(url(b2, `payments/${paymentId}`))).expect(404);
    const otherClub = await ds.getRepository(Club).findOneByOrFail({ slug: SLUGS[1] });
    const otherUrl = `/clubs/${otherClub.id}/bookings/${b.id}`;
    await as(http().post(`${otherUrl}/payments`), 'otro')
      .send({ method: 'cash', players: 1, expectedPaid: 0 })
      .expect(404);
    await as(http().delete(`${otherUrl}/payments/${paymentId}`), 'otro').expect(404);
    await as(http().patch(`${otherUrl}/players`), 'otro')
      .send({ players: 2 })
      .expect(404);
    await http().post(url(b)).send({ method: 'cash', players: 1 }).expect(401);
  });

  it('valida medio, jugadores y monto', async () => {
    const b = await book();
    for (const body of [
      { method: 'mercadopago', players: 1 },
      { method: 'cash', players: 0 },
      { method: 'cash', players: 1, amount: 0 },
      { method: 'cash', players: 1, amount: 10.5 },
      { method: 'cash', players: 1, expectedPaid: -1 },
      { method: 'cash', players: 1, expectedPaid: undefined },
    ])
      await pay(b, body).expect(400);
  });

  it('por cobrar: hoy y días anteriores, sin los que todavía se juegan', async () => {
    const now = new Date('2026-12-02T20:00:00-03:00');
    const at = (d: string) => ({
      startsAt: new Date(`${d}:00-03:00`),
      endsAt: new Date(+new Date(`${d}:00-03:00`) + HOUR),
    });
    await ds.getRepository(Club).update(club.id, { paymentsSince: new Date('2026-11-01T00:00:00Z') });
    const fresh = await ds.getRepository(Club).findOneByOrFail({ id: club.id });
    const b = await book(at('2026-12-02T18:00'));
    const yesterday = await book(at('2026-12-01T22:00'));
    await book(at('2026-12-02T19:30'));
    const ended = await book({ ...at('2026-12-02T21:00'), status: 'confirmed', endedAt: now });
    await pay(b, { method: 'cash', players: 5 }).expect(201);

    const service = app.get(TurnPaymentsService);
    const all = await service.pending(fresh, undefined, now);
    expect(all.today).toMatchObject({ count: 2, total: 19000 + 38000 });
    expect(all.today.bookings.map((x) => x.id)).toEqual([ended.id, b.id]);
    expect(all.earlier).toMatchObject({ count: 1, total: 38000 });
    expect(all.earlier.bookings[0].id).toBe(yesterday.id);

    const oneDay = await service.pending(fresh, '2026-12-01', now);
    expect([oneDay.today.count, oneDay.earlier.count]).toEqual([0, 1]);
  });
});
