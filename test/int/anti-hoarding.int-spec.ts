/**
 * Freno al acaparamiento contra Postgres real: niveles de confianza, topes con concurrencia, bloqueo por strikes,
 * modo aprobación (la pendiente ocupa la cancha), job de estados, alerta de ráfaga y cancelación en lote.
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { BookingLifecycleService } from '@/bookings/booking-lifecycle.service';
import { BookingOutcomesService } from '@/bookings/booking-outcomes.service';
import { panelBookingView, publicBookingView } from '@/bookings/booking.views';
import { BurstAlertService } from '@/bookings/burst-alert.service';
import { ClubsService } from '@/clubs/clubs.service';
import { PublicBookingsService } from '@/bookings/public-bookings.service';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import { CustomersService } from '@/customers/customers.service';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const SLUGS = ['test-int-acapara', 'test-int-acapara-otro'];
const APPROVER_EMAIL = 'test-int-acapara@pelotaya.test';

describe('Freno al acaparamiento (Postgres)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let publicBookings: PublicBookingsService;
  let outcomes: BookingOutcomesService;
  let lifecycle: BookingLifecycleService;
  let burst: BurstAlertService;
  let trust: CustomerTrustService;
  let customers: CustomersService;
  let approverId: string;
  let club: Club;
  let otherClub: Club;
  let court: Court;
  let otherCourt: Court;

  // "Ahora" fijo: lunes 30/11/2026 10:00. Se reserva del martes 1/12 en adelante (franjas todos los días 8 a 23).
  const now = new Date('2026-11-30T10:00:00-03:00');
  let phoneSeq = 0;
  const newPhone = () => `11 62${String(++phoneSeq).padStart(2, '0')}-0000`;
  const at = (date: string, hour: number) => localToInstant(date, hour * 60, TZ);
  const book = (phone: string, startsAt: Date, c = club, courtId = court.id) =>
    publicBookings.create(c, { courtId, startsAt, name: 'Jugador', phone }, now);
  const reloadClub = async () => (club = await ds.getRepository(Club).findOneByOrFail({ id: club.id }));

  /** Crea el cliente sin reservas, con la misma normalización de teléfono que la API. */
  const ensureCustomer = (phone: string): Promise<Customer> =>
    customers.upsertByPhone(club.id, 'Jugador', phone, { overwriteName: false });

  /** Carga historial directo (turnos pasados), como si ya hubiera jugado o faltado. */
  async function history(phone: string, status: 'completed' | 'no_show', daysAgo: number) {
    const customer = await ensureCustomer(phone);
    const startsAt = new Date(now.getTime() - daysAgo * 24 * 3600_000);
    await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: customer.id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 3600_000),
      price: 1000,
      kind: 'booking',
      source: 'manual',
      status,
    });
    return customer;
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    publicBookings = app.get(PublicBookingsService);
    outcomes = app.get(BookingOutcomesService);
    lifecycle = app.get(BookingLifecycleService);
    burst = app.get(BurstAlertService);
    trust = app.get(CustomerTrustService);
    customers = app.get(CustomersService);

    await ds.getRepository(User).delete({ email: APPROVER_EMAIL });
    approverId = (
      await ds.getRepository(User).save({ email: APPROVER_EMAIL, name: 'Encargado Test', passwordHash: 'x' })
    ).id;

    for (const slug of SLUGS) await ds.getRepository(Club).delete({ slug });
    const make = async (slug: string) => {
      const c = await ds
        .getRepository(Club)
        .save({ name: 'Club Acapara', slug, address: '-', city: '-', lifecycle: 'pilot' });
      const ct = await ds
        .getRepository(Court)
        .save({ clubId: c.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
      await ds.getRepository(PriceRule).save(
        [0, 1, 2, 3, 4, 5, 6].map((d) => ({
          courtId: ct.id,
          dayOfWeek: d,
          startMinute: 8 * 60,
          endMinute: 23 * 60,
          price: 30000,
        })),
      );
      return [c, ct] as const;
    };
    [club, court] = await make(SLUGS[0]);
    [otherClub, otherCourt] = await make(SLUGS[1]);
  });

  afterAll(async () => {
    for (const slug of SLUGS) await ds.getRepository(Club).delete({ slug });
    await ds.getRepository(User).delete({ email: APPROVER_EMAIL });
    await app.close();
  });

  describe('topes por nivel', () => {
    it('número nuevo: 2 reservas pasan, la tercera responde TOO_MANY_BOOKINGS', async () => {
      const phone = newPhone();
      await book(phone, at('2026-12-01', 9));
      const second = await book(phone, at('2026-12-01', 10));
      expect(second.booking.customerTier).toBe('new');
      await expect(book(phone, at('2026-12-01', 11))).rejects.toMatchObject({
        response: { code: 'TOO_MANY_BOOKINGS', statusCode: 422 },
      });
    });

    it('número nuevo con 3 POST simultáneos: nunca supera el tope de 2', async () => {
      const phone = newPhone();
      const results = await Promise.allSettled([12, 13, 14].map((h) => book(phone, at('2026-12-01', h))));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    });

    it('cliente conocido (ya jugó): puede pasar el tope de nuevo', async () => {
      const phone = newPhone();
      await history(phone, 'completed', 5);
      for (const h of [9, 10, 11]) await book(phone, at('2026-12-02', h));
      const { booking } = await book(phone, at('2026-12-02', 12));
      expect(booking.customerTier).toBe('known');
    });

    it('dos "no vino" en 90 días: bloqueado, con la MISMA respuesta que el tope (no revela que está bloqueado)', async () => {
      const phone = newPhone();
      await history(phone, 'no_show', 40);
      await history(phone, 'no_show', 3);
      await expect(book(phone, at('2026-12-03', 9))).rejects.toMatchObject({
        response: { code: 'TOO_MANY_BOOKINGS', statusCode: 422 },
      });
    });

    it('de confianza: sin tope; bloquear lo frena; desbloquear lo devuelve a la web y queda auditado', async () => {
      const phone = newPhone();
      const c = await ensureCustomer(phone);
      await trust.applyAction(club.id, c.id, 'trust', approverId, now);
      for (const h of [9, 10, 11]) await book(phone, at('2026-12-04', h));

      await trust.applyAction(club.id, c.id, 'block', approverId, now);
      await expect(book(phone, at('2026-12-04', 12))).rejects.toMatchObject({
        response: { code: 'TOO_MANY_BOOKINGS' },
      });
      const after = await trust.applyAction(club.id, c.id, 'reset', approverId, now);
      expect(after.tier).toBe('new');
      expect(await ds.getRepository(Customer).findOneByOrFail({ id: c.id })).toMatchObject({
        trustUpdatedByUserId: approverId,
        trustOverride: null,
      });
    });

    it('quitar la confianza conserva los "no vino": con 2 en 90 días queda bloqueado; desbloquear los borra', async () => {
      const phone = newPhone();
      await history(phone, 'no_show', 40);
      await history(phone, 'no_show', 3);
      const c = await ensureCustomer(phone);
      await trust.applyAction(club.id, c.id, 'trust', approverId, now);
      await book(phone, at('2026-12-10', 9));

      expect(await trust.applyAction(club.id, c.id, 'untrust', approverId, now)).toEqual({
        tier: 'blocked',
        strikes: 2,
      });
      await expect(book(phone, at('2026-12-10', 10))).rejects.toMatchObject({
        response: { code: 'TOO_MANY_BOOKINGS' },
      });
      expect(await trust.applyAction(club.id, c.id, 'reset', approverId, now)).toEqual({ tier: 'new', strikes: 0 });
    });

    it('un turno web jugado hace "conocido" recién cuando venció el plazo para marcar "no vino" (7 días)', async () => {
      const phone = newPhone();
      const c = await ensureCustomer(phone);
      const playedWeb = (daysAgo: number) => {
        const startsAt = new Date(now.getTime() - daysAgo * 24 * 3600_000);
        return ds.getRepository(Booking).save({
          clubId: club.id,
          courtId: court.id,
          customerId: c.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3600_000),
          price: 1000,
          kind: 'booking',
          source: 'web',
          status: 'completed',
        });
      };
      await playedWeb(2);
      expect((await trust.trustOf(club.id, c.id, now)).tier).toBe('new');
      await playedWeb(8);
      expect((await trust.trustOf(club.id, c.id, now)).tier).toBe('known');
    });

    it('los turnos que carga el club no consumen el tope web', async () => {
      const phone = newPhone();
      const c = await ensureCustomer(phone);
      for (const h of [9, 10, 11]) {
        const startsAt = at('2026-12-08', h);
        await ds.getRepository(Booking).save({
          clubId: club.id,
          courtId: court.id,
          customerId: c.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3600_000),
          price: 1000,
          kind: 'booking',
          source: 'manual',
          status: 'confirmed',
        });
      }
      await expect(book(phone, at('2026-12-08', 12))).resolves.toBeDefined();
    });

    it('al jugador se le muestra el nombre que escribió, nunca el que el club tiene guardado', async () => {
      const phone = newPhone();
      await customers.upsertByPhone(club.id, 'Juan Real', phone, { overwriteName: true });
      const { booking } = await publicBookings.create(
        club,
        { courtId: court.id, startsAt: at('2026-12-08', 15), name: 'Impostor', phone },
        now,
      );
      expect(publicBookingView(booking).customerName).toBe('Impostor');
      expect(booking.customer?.name).toBe('Juan Real');
      expect(panelBookingView(booking).nameMismatch).toBe(true);
    });
  });

  describe('aislamiento entre clubes', () => {
    it('no se puede actuar sobre clientes ni reservas de otro club', async () => {
      const { booking } = await book(newPhone(), at('2026-12-09', 9));
      await expect(
        trust.applyAction(otherClub.id, booking.customerId!, 'trust', approverId, now),
      ).rejects.toMatchObject({
        response: { code: 'NOT_FOUND' },
      });
      await expect(outcomes.approve(otherClub, approverId, booking.id, now)).rejects.toMatchObject({
        response: { code: 'NOT_FOUND' },
      });
      await expect(outcomes.markAttended(otherClub, booking.id)).rejects.toMatchObject({
        response: { code: 'NOT_FOUND' },
      });
    });

    it('settings: el tope de nuevos no puede superar al de conocidos', async () => {
      await expect(
        app.get(ClubsService).updateWebBookingSettings(club.id, {
          maxActiveNew: 8,
          maxActiveKnown: 7,
          requireApprovalForNew: false,
          burstThreshold: 4,
          burstWindowMinutes: 30,
        }),
      ).rejects.toMatchObject({ response: { code: 'BAD_LIMITS' } });
    });
  });

  describe('no vino / sí vino', () => {
    it('marcar "no vino" baja a un conocido a nuevo, y "sí vino" lo deshace', async () => {
      const phone = newPhone();
      const c = await history(phone, 'completed', 10);
      // Turno de ayer, todavía confirmado (el job no corrió).
      const startsAt = new Date(now.getTime() - 24 * 3600_000);
      const b = await ds.getRepository(Booking).save({
        clubId: club.id,
        courtId: court.id,
        customerId: c.id,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3600_000),
        price: 1000,
        kind: 'booking',
        source: 'web',
        status: 'confirmed',
      });
      expect((await trust.trustOf(club.id, c.id, now)).tier).toBe('known');

      const marked = await outcomes.markNoShow(club, b.id, now);
      expect(marked.status).toBe('no_show');
      expect(await trust.trustOf(club.id, c.id, now)).toEqual({ tier: 'new', strikes: 1 });

      expect(marked.noShowAt).toEqual(now);

      const undone = await outcomes.markAttended(club, b.id);
      expect(undone).toMatchObject({ status: 'completed', noShowAt: null });
      // El turno web jugado ayer todavía no cuenta (plazo de 7 días), pero el de hace 10 días (manual) sí.
      expect((await trust.trustOf(club.id, c.id, now)).tier).toBe('known');
    });

    it('no se puede marcar "no vino" antes de que empiece el turno', async () => {
      const { booking } = await book(newPhone(), at('2026-12-05', 9));
      await expect(outcomes.markNoShow(club, booking.id, now)).rejects.toMatchObject({
        response: { code: 'NOT_STARTED' },
      });
    });
  });

  describe('modo aprobación', () => {
    beforeAll(async () => {
      await ds.getRepository(Club).update({ id: club.id }, { requireApprovalForNew: true });
      await reloadClub();
    });
    afterAll(async () => {
      await ds.getRepository(Club).update({ id: club.id }, { requireApprovalForNew: false });
      await reloadClub();
    });

    it('la reserva de un número nuevo queda pendiente y OCUPA el horario', async () => {
      const startsAt = at('2026-12-06', 9);
      const { booking } = await book(newPhone(), startsAt);
      expect(booking.status).toBe('pending_approval');
      await expect(book(newPhone(), startsAt)).rejects.toMatchObject({ response: { code: 'SLOT_TAKEN' } });
    });

    it('aprobar la confirma; rechazar la cancela y libera el horario', async () => {
      const a = await book(newPhone(), at('2026-12-06', 10));
      const approved = await outcomes.approve(club, approverId, a.booking.id, now);
      expect(approved.status).toBe('confirmed');
      expect(approved.approvedAt).not.toBeNull();
      // El jugador se entera de que la confirmó el club.
      expect(publicBookingView(await publicBookings.findByToken(a.manageToken, now)).approvedAt).toBe(
        approved.approvedAt?.toISOString(),
      );

      const startsAt = at('2026-12-06', 11);
      const r = await book(newPhone(), startsAt);
      expect((await outcomes.reject(club, r.booking.id, now)).status).toBe('cancelled');
      // El jugador no ve "Cancelaste": ve que la canceló el club.
      expect(publicBookingView(await publicBookings.findByToken(r.manageToken, now)).cancelledBy).toBe('club');
      await expect(book(newPhone(), startsAt)).resolves.toBeDefined();
    });

    it('el aviso cuenta las pendientes y dice cuándo es la más próxima', async () => {
      await book(newPhone(), at('2026-12-10', 20));
      const pending = await ds.getRepository(Booking).find({
        where: { clubId: club.id, status: 'pending_approval' },
        order: { startsAt: 'ASC' },
      });
      const alerts = await burst.alerts(club, now);
      expect(alerts.pendingApprovals).toBe(pending.length);
      expect(alerts.nextPendingAt?.toISOString()).toBe(pending[0].startsAt.toISOString());
    });

    it('un turno que empieza en menos de 2 h no queda pendiente (se confirma)', async () => {
      // "Ahora" = 30/11 10:00; el turno de las 11:00 está dentro del plazo de aprobación.
      const { booking } = await book(newPhone(), at('2026-11-30', 11));
      expect(booking.status).toBe('confirmed');
    });

    it('el jugador puede soltar su pendiente aunque haya pasado el plazo de cancelación', async () => {
      const r = await book(newPhone(), at('2026-11-30', 13));
      expect(r.booking.status).toBe('pending_approval');
      // A las 10:30 ya pasó el límite de 3 h para cancelar un turno de las 13:00, pero no está confirmada.
      const later = new Date(now.getTime() + 30 * 60_000);
      await expect(publicBookings.cancelByToken(r.manageToken, later)).resolves.toMatchObject({ status: 'cancelled' });
    });

    it('no se puede aprobar un turno que ya empezó', async () => {
      const r = await book(newPhone(), at('2026-11-30', 14));
      const afterStart = at('2026-11-30', 14.5);
      await expect(outcomes.approve(club, approverId, r.booking.id, afterStart)).rejects.toMatchObject({
        response: { code: 'NOT_ACTIVE' },
      });
    });

    it('un cliente conocido no pasa por aprobación', async () => {
      const phone = newPhone();
      await history(phone, 'completed', 2);
      const { booking } = await book(phone, at('2026-12-06', 14));
      expect(booking.status).toBe('confirmed');
    });
  });

  describe('job de estados', () => {
    it('completa los turnos terminados y vence las pendientes a 2 h del turno (idempotente)', async () => {
      const c = await ensureCustomer(newPhone());
      const save = (startsAt: Date, status: 'confirmed' | 'pending_approval') =>
        ds.getRepository(Booking).save({
          clubId: club.id,
          courtId: court.id,
          customerId: c.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3600_000),
          price: 1000,
          kind: 'booking',
          source: 'web',
          status,
        });
      const ended = await save(new Date(now.getTime() - 3 * 3600_000), 'confirmed');
      // Justo en el límite de 2 h (12:00): vence. Horario libre (otros tests usan 11 y 14 de este día).
      const soon = await save(new Date(now.getTime() + 2 * 3600_000), 'pending_approval');
      const later = await save(new Date(now.getTime() + 5 * 3600_000), 'pending_approval');

      const first = await lifecycle.run(now);
      expect(first.completed).toBeGreaterThanOrEqual(1);
      expect(first.expired).toBeGreaterThanOrEqual(1);
      const repo = ds.getRepository(Booking);
      expect((await repo.findOneByOrFail({ id: ended.id })).status).toBe('completed');
      expect(await repo.findOneByOrFail({ id: soon.id })).toMatchObject({
        status: 'cancelled',
        cancelledBy: 'system',
        cancelReason: 'approval_expired',
      });
      expect((await repo.findOneByOrFail({ id: later.id })).status).toBe('pending_approval');

      expect(await lifecycle.run(now)).toEqual({ completed: 0, expired: 0 });
    });
  });

  describe('alerta de ráfaga', () => {
    it('muestra la ráfaga, cancela el lote sin tocar otro club y "Está todo bien" la oculta', async () => {
      await ds
        .getRepository(Club)
        .update({ id: club.id }, { burstThreshold: 3, burstWindowMinutes: 240, burstAckAt: new Date() });
      await reloadClub();
      const realNow = new Date();
      expect((await burst.alerts(club, realNow)).burst).toBeNull();

      const ids: string[] = [];
      for (const h of [15, 16, 17]) ids.push((await book(newPhone(), at('2026-12-07', h))).booking.id);
      const alert = (await burst.alerts(club, new Date())).burst;
      expect(alert?.count).toBe(3);

      const foreign = await book(newPhone(), at('2026-12-07', 15), otherClub, otherCourt.id);
      // Mismo "ahora" fijo que las reservas: con el reloj real, el 7/12 a las 15 ya pasó y no se cancela.
      const r = await burst.cancelBatch(club, [...ids, foreign.booking.id], now);
      expect(r.cancelled).toBe(3);
      const repo = ds.getRepository(Booking);
      expect((await repo.findOneByOrFail({ id: foreign.booking.id })).status).toBe('confirmed');
      expect((await burst.alerts(club, new Date())).burst).toBeNull();

      for (const h of [18, 19, 20]) await book(newPhone(), at('2026-12-07', h));
      expect((await burst.alerts(club, new Date())).burst?.count).toBe(3);
      await burst.acknowledge(club, new Date());
      await reloadClub();
      expect((await burst.alerts(club, new Date())).burst).toBeNull();
    });

    it('"desde las…" es la hora de la primera reserva que cuenta, no el inicio de la ventana', async () => {
      // "Está todo bien" recién apretado (las reservas de los tests anteriores no cuentan) y reservas un rato después.
      const ackAt = new Date();
      await ds
        .getRepository(Club)
        .update({ id: club.id }, { burstThreshold: 2, burstWindowMinutes: 240, burstAckAt: ackAt });
      await reloadClub();

      await new Promise((r) => setTimeout(r, 50));
      for (const h of [21, 22]) await book(newPhone(), at('2026-12-07', h));
      const alert = (await burst.alerts(club, new Date())).burst;

      expect(alert?.count).toBe(2);
      expect(alert?.since.getTime()).toBeGreaterThan(ackAt.getTime());
      expect(alert?.since.toISOString()).toBe(alert?.bookings[0].createdAt.toISOString());
    });
  });
});
