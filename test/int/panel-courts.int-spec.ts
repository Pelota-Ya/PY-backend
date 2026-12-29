/**
 * Canchas y precios desde el panel, por HTTP: solo el dueño edita, los horarios se validan, avisa si quedan turnos
 * fuera del horario nuevo y los turnos ya reservados conservan su precio.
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
import { localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { insertBooking } from '@/bookings/booking-insert';
import { PanelBookingsService } from '@/bookings/panel-bookings.service';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { isApiError } from '@/common/api-error';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const PASSWORD = 'una-clave-de-prueba';
const mail = (who: string) => `${who}@test-panel-courts.test`;
const SLUGS = ['test-panel-courts', 'test-panel-courts-otro'];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const h = (hours: number) => hours * 60;
const schedule = (to: number, price = 30000) => [{ days: ALL_DAYS, startMinute: h(9), endMinute: h(to), price }];

describe('Panel: canchas y precios', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let otherCourt: Court;
  let courtId: string;
  const cookies: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({
    get: (path: string) => http().get(path).set('Cookie', cookies[who]),
    post: (path: string, body: object) => http().post(path).set('Cookie', cookies[who]).send(body),
    put: (path: string, body: object) => http().put(path).set('Cookie', cookies[who]).send(body),
    patch: (path: string, body: object) => http().patch(path).set('Cookie', cookies[who]).send(body),
    delete: (path: string) => http().delete(path).set('Cookie', cookies[who]),
  });
  const courts = () => `/clubs/${club.id}/courts`;
  const body = (extra: object = {}) => ({
    name: 'Cancha 1',
    sportCode: 'futbol5',
    slotMinutes: 60,
    active: true,
    schedule: schedule(23),
    ...extra,
  });

  const clean = async () => {
    const users = await ds.getRepository(User).findBy({ email: In([mail('owner'), mail('staff')]) });
    if (users.length) await ds.getRepository(AdminAudit).delete({ actorUserId: In(users.map((u) => u.id)) });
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
    club = await clubs.save({ name: 'Club Canchas', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    const other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    otherCourt = await ds
      .getRepository(Court)
      .save({ clubId: other.id, name: 'Ajena', sportCode: 'padel', slotMinutes: 60 });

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

  it('el dueño crea una cancha; el reintento con el mismo id no la duplica', async () => {
    const created = { id: randomUUID(), ...body() };
    delete (created as { active?: boolean }).active;
    const r = await as('owner').post(courts(), created);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ id: created.id, name: 'Cancha 1', active: true });
    expect(r.body.priceRules).toHaveLength(7);
    courtId = created.id;

    expect((await as('owner').post(courts(), created)).status).toBe(201);
    expect(await ds.getRepository(Court).countBy({ clubId: club.id })).toBe(1);
  });

  it('el encargado ve las canchas pero no las edita', async () => {
    expect((await as('staff').get(courts())).status).toBe(200);
    expect((await as('staff').put(`${courts()}/${courtId}`, body())).status).toBe(403);
    expect((await as('staff').post(courts(), { id: randomUUID(), ...body() })).status).toBe(403);
  });

  it('el dueño elige que el contador arranque solo; editar la cancha no lo cambia', async () => {
    const path = `${courts()}/auto-start`;
    expect((await as('owner').get(courts())).body[0].autoStart).toBe(false);
    const r = await as('owner').patch(path, { courtIds: [courtId], autoStart: true });
    expect(r.status).toBe(200);
    expect(r.body).toEqual([expect.objectContaining({ id: courtId, autoStart: true })]);
    const edited = await as('owner').put(`${courts()}/${courtId}`, body());
    expect(edited.body.autoStart).toBe(true);
    const agenda = await as('staff').get(`/clubs/${club.id}/agenda?date=2030-01-10`);
    expect(agenda.body.courts[0].autoStart).toBe(true);
    expect((await as('staff').patch(path, { courtIds: [courtId], autoStart: false })).status).toBe(403);
    expect((await as('owner').patch(path, { courtIds: [], autoStart: false })).status).toBe(400);
  });

  it('con una cancha de otro club en la lista no cambia ninguna', async () => {
    const r = await as('owner').patch(`${courts()}/auto-start`, {
      courtIds: [courtId, otherCourt.id],
      autoStart: false,
    });
    expect(r.status).toBe(404);
    expect((await ds.getRepository(Court).findOneByOrFail({ id: courtId })).autoStart).toBe(true);
  });

  it('una cancha de otro club no existe para este panel', async () => {
    expect((await as('owner').put(`${courts()}/${otherCourt.id}`, body())).status).toBe(404);
  });

  it('crear una cancha con el id de la de otro club no se la saca', async () => {
    const created = { id: otherCourt.id, ...body() };
    delete (created as { active?: boolean }).active;
    const r = await as('owner').post(courts(), created);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('COURT_ID_TAKEN');
    const kept = await ds.getRepository(Court).findOneByOrFail({ id: otherCourt.id });
    expect(kept).toMatchObject({ clubId: otherCourt.clubId, name: otherCourt.name });
  });

  it('rechaza horarios que se pisan', async () => {
    const r = await as('owner').put(`${courts()}/${courtId}`, {
      ...body(),
      schedule: [...schedule(23), { days: [1], startMinute: h(20), endMinute: h(22), price: 1 }],
    });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('SCHEDULE_OVERLAP');
  });

  describe('con un turno reservado el lunes 7/1/2030 a las 22', () => {
    let bookingId: string;

    beforeAll(async () => {
      const startsAt = localToInstant('2030-01-07', h(22), TZ);
      const booking = await app.get(PanelBookingsService).createManual(
        club,
        null,
        {
          kind: 'booking',
          courtId,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 60 * 60_000),
          customerName: 'Juan Prueba',
          customerPhone: '11 6400-0002',
        },
        new Date(),
      );
      bookingId = booking.id;
    });

    it('si el horario nuevo lo deja afuera, avisa cuántos quedan', async () => {
      const r = await as('owner').put(`${courts()}/${courtId}`, body({ schedule: schedule(21, 50000) }));
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'BOOKINGS_OUTSIDE_SCHEDULE', details: { bookings: 1, recurring: 0 } });
    });

    it('con confirmOutside guarda; el turno sigue en pie y conserva su precio', async () => {
      const r = await as('owner').put(
        `${courts()}/${courtId}`,
        body({ schedule: schedule(21, 50000), confirmOutside: true }),
      );
      expect(r.status).toBe(200);
      expect(r.body.priceRules[0]).toMatchObject({ endMinute: h(21), price: 50000 });
      const booking = await ds.getRepository(Booking).findOneByOrFail({ id: bookingId });
      expect(booking).toMatchObject({ status: 'confirmed', price: 30000 });
    });

    it('cambiar solo el precio no pide confirmación', async () => {
      const r = await as('owner').put(`${courts()}/${courtId}`, body({ schedule: schedule(23, 42000) }));
      expect(r.status).toBe(200);
    });

    it('no deja desactivar una cancha con turnos por jugar', async () => {
      const r = await as('owner').put(`${courts()}/${courtId}`, body({ active: false }));
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('COURT_HAS_BOOKINGS');
    });
  });

  describe('borrar una cancha', () => {
    let doomed: Court;
    let upcomingId: string;
    let ruleId: string;
    let knownId: string;
    let blockedId: string;
    const tiers = async () => {
      const t = await app.get(CustomerTrustService).trustOfMany(club.id, [knownId, blockedId], new Date());
      return [t.get(knownId)?.tier, t.get(blockedId)?.tier];
    };
    let movedId: string;

    beforeAll(async () => {
      const id = randomUUID();
      const { active: _, ...create } = body({ name: 'Cancha Vieja' });
      expect((await as('owner').post(courts(), { id, ...create })).status).toBe(201);
      doomed = await ds.getRepository(Court).findOneByOrFail({ id });
      const at = (date: string, hour: number) => localToInstant(date, h(hour), TZ);
      const customer = await ds
        .getRepository(Customer)
        .save({ clubId: club.id, name: 'Los del martes', phoneE164: '+5491164000004' });
      // Un turno jugado (en el pasado no se puede cargar por el servicio).
      await ds.getRepository(Booking).save({
        clubId: club.id,
        courtId: doomed.id,
        startsAt: at('2020-03-02', 20),
        endsAt: at('2020-03-02', 21),
        customerId: customer.id,
        source: 'manual',
        status: 'completed',
      });
      knownId = customer.id;
      // Dos "no vino" recientes en esta cancha: el número queda bloqueado para la web.
      const flaky = await ds
        .getRepository(Customer)
        .save({ clubId: club.id, name: 'Faltador', phoneE164: '+5491164000005' });
      blockedId = flaky.id;
      for (const daysAgo of [10, 3]) {
        const startsAt = new Date(Date.now() - daysAgo * 86_400_000);
        await ds.getRepository(Booking).save({
          clubId: club.id,
          courtId: doomed.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3_600_000),
          customerId: flaky.id,
          source: 'web',
          status: 'no_show',
          noShowAt: new Date(startsAt.getTime() + 7_200_000),
        });
      }
      const manual = (input: object) =>
        app.get(PanelBookingsService).createManual(club, null, { courtId: doomed.id, ...input } as never, new Date());
      upcomingId = (
        await manual({
          kind: 'booking',
          startsAt: at('2030-01-08', 20),
          endsAt: at('2030-01-08', 21),
          customerName: 'Ana Borrada',
          customerPhone: '11 6400-0003',
        })
      ).id;
      await manual({
        kind: 'block',
        startsAt: at('2030-01-09', 20),
        endsAt: at('2030-01-09', 21),
        blockReason: 'Lluvia',
      });
      ruleId = (
        await ds.getRepository(RecurringBooking).save({
          clubId: club.id,
          courtId: doomed.id,
          customerId: customer.id,
          dayOfWeek: 2,
          startMinute: h(21),
          durationMinutes: 60,
          weeksOfMonth: [1, 3],
          startsOn: '2030-01-01',
        })
      ).id;
      // Turno de OTRA cancha que quedó apuntando al turno fijo (lo movieron de cancha): tiene que sobrevivir.
      movedId = (
        await ds.getRepository(Booking).save({
          clubId: club.id,
          courtId,
          customerId: customer.id,
          recurringBookingId: ruleId,
          occurrenceDate: '2030-01-15',
          startsAt: at('2030-01-15', 10),
          endsAt: at('2030-01-15', 11),
          source: 'recurring',
        })
      ).id;
    });

    it('antes de borrar, muestra todo lo que se pierde', async () => {
      const r = await as('owner').get(`${courts()}/${doomed.id}/deletion`);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        courtName: 'Cancha Vieja',
        pastBookings: 3,
        upcomingBlocks: 1,
        upcoming: [
          { id: upcomingId, customerName: 'Ana Borrada', customerPhone: '+5491164000003', recurringBookingId: null },
        ],
        recurring: [
          {
            id: ruleId,
            dayOfWeek: 2,
            startMinute: h(21),
            weeksOfMonth: [1, 3],
            endsOn: null,
            // 1/1/2030 es el 1º martes. La del 15/1 (3º) se había pasado a otra cancha: sigue en pie.
            nextDate: '2030-01-01',
            kept: [{ startsAt: localToInstant('2030-01-15', h(10), TZ).toISOString(), courtName: 'Cancha 1' }],
            continues: null,
            customerName: 'Los del martes',
            customerPhone: '+5491164000004',
          },
        ],
      });
    });

    it('cada fecha dice de qué turno fijo es, también si la movieron o si el turno fijo es de otra cancha', async () => {
      const bookings = ds.getRepository(Booking);
      const otherRule = await ds.getRepository(RecurringBooking).save({
        clubId: club.id,
        courtId,
        customerId: knownId,
        dayOfWeek: 4,
        startMinute: h(21),
        durationMinutes: 60,
        startsOn: '2030-01-01',
      });
      const date = (recurringBookingId: string, occurrenceDate: string, day: string) =>
        bookings.save({
          clubId: club.id,
          courtId: doomed.id,
          customerId: knownId,
          recurringBookingId,
          occurrenceDate,
          occurrenceMoved: true,
          startsAt: localToInstant(day, h(10), TZ),
          endsAt: localToInstant(day, h(11), TZ),
          source: 'recurring',
        });
      const own = await date(ruleId, '2030-02-05', '2030-02-06');
      const foreign = await date(otherRule.id, '2030-02-07', '2030-02-08');
      try {
        const r = await as('owner').get(`${courts()}/${doomed.id}/deletion`);
        const upcoming = r.body.upcoming as { id: string; recurringBookingId: string | null }[];
        expect(upcoming.map((u) => [u.id, u.recurringBookingId])).toEqual([
          [upcomingId, null],
          [own.id, ruleId],
          [foreign.id, otherRule.id],
        ]);
        // El de la otra cancha sigue: no está entre los que se terminan.
        expect((r.body.recurring as { id: string }[]).map((x) => x.id)).toEqual([ruleId]);
      } finally {
        await bookings.delete([own.id, foreign.id]);
        await ds.getRepository(RecurringBooking).delete({ id: otherRule.id });
      }
    });

    it('la próxima fecha de un turno fijo saltea las que ya tienen fila: salteada, agendada o en otra cancha', async () => {
      const skipped = await ds.getRepository(Booking).save({
        clubId: club.id,
        courtId: doomed.id,
        customerId: knownId,
        recurringBookingId: ruleId,
        occurrenceDate: '2030-01-01',
        startsAt: localToInstant('2030-01-01', h(21), TZ),
        endsAt: localToInstant('2030-01-01', h(22), TZ),
        source: 'recurring',
        status: 'cancelled',
      });
      const next = async () => {
        const r = await as('owner').get(`${courts()}/${doomed.id}/deletion`);
        return (r.body.recurring as { nextDate: string | null }[]).map((x) => x.nextDate);
      };
      const rules = ds.getRepository(RecurringBooking);
      try {
        // 1/1 salteada y 15/1 en otra cancha: la que sigue es el 1º martes de febrero.
        expect(await next()).toEqual(['2030-02-05']);
        await rules.update({ id: ruleId }, { endsOn: '2030-01-31' });
        expect(await next()).toEqual([null]);
      } finally {
        await rules.update({ id: ruleId }, { endsOn: null });
        await ds.getRepository(Booking).delete({ id: skipped.id });
      }
    });

    it('dice si el turno fijo sigue en otra cancha porque lo habían pasado desde una fecha', async () => {
      const rules = ds.getRepository(RecurringBooking);
      const { id: _, ...old } = await rules.findOneByOrFail({ id: ruleId });
      await rules.update({ id: ruleId }, { endsOn: '2030-03-04' });
      const next = await rules.save({ ...old, courtId, startsOn: '2030-03-05' });
      const continues = async () => {
        const r = await as('owner').get(`${courts()}/${doomed.id}/deletion`);
        return (r.body.recurring as { continues: unknown }[]).map((x) => x.continues);
      };
      try {
        expect(await continues()).toEqual([{ courtName: 'Cancha 1', from: '2030-03-05' }]);
        // Otro turno fijo del mismo jugador que no arranca justo después no es la continuación.
        await rules.update({ id: next.id }, { startsOn: '2030-03-12' });
        expect(await continues()).toEqual([null]);
      } finally {
        await rules.delete({ id: next.id });
        await rules.update({ id: ruleId }, { endsOn: null });
      }
    });

    it('el encargado no puede ni ver el resumen ni borrar', async () => {
      expect((await as('staff').get(`${courts()}/${doomed.id}/deletion`)).status).toBe(403);
      expect((await as('staff').delete(`${courts()}/${doomed.id}`)).status).toBe(403);
    });

    it('una cancha de otro club no se puede borrar', async () => {
      expect((await as('owner').get(`${courts()}/${otherCourt.id}/deletion`)).status).toBe(404);
      expect((await as('owner').delete(`${courts()}/${otherCourt.id}`)).status).toBe(404);
      expect(await ds.getRepository(Court).existsBy({ id: otherCourt.id })).toBe(true);
    });

    it('borra la cancha con todos sus turnos y turnos fijos, y devuelve a quién avisar', async () => {
      expect(await tiers()).toEqual(['known', 'blocked']);
      const r = await as('owner').delete(`${courts()}/${doomed.id}`);
      expect(r.status).toBe(200);
      // Los turnos se fueron, pero el nivel de confianza de cada número quedó igual.
      expect(await tiers()).toEqual(['known', 'blocked']);
      expect(r.body.upcoming).toEqual([expect.objectContaining({ id: upcomingId, customerPhone: '+5491164000003' })]);
      expect(await ds.getRepository(Court).existsBy({ id: doomed.id })).toBe(false);
      expect(await ds.getRepository(Booking).countBy({ courtId: doomed.id })).toBe(0);
      expect(await ds.getRepository(RecurringBooking).countBy({ courtId: doomed.id })).toBe(0);
      // Las otras canchas del club siguen.
      expect(await ds.getRepository(Court).existsBy({ id: courtId })).toBe(true);
      expect((await as('owner').delete(`${courts()}/${doomed.id}`)).status).toBe(404);
      const moved = await ds.getRepository(Booking).findOneByOrFail({ id: movedId });
      expect(moved).toMatchObject({ status: 'confirmed', recurringBookingId: null });
      // Queda registrado quién la borró y cuánto se perdió; el 404 del reintento no suma otra entrada.
      const owner = await ds.getRepository(User).findOneByOrFail({ email: mail('owner') });
      const audits = await ds.getRepository(AdminAudit).findBy({ clubId: club.id, action: 'court_deleted' });
      expect(audits).toEqual([
        expect.objectContaining({
          actorUserId: owner.id,
          detail: {
            courtId: doomed.id,
            courtName: 'Cancha Vieja',
            pastBookings: 3,
            upcomingBookings: 1,
            upcomingBlocks: 1,
            recurringBookings: 1,
          },
        }),
      ]);
    });

    it('una reserva que llega cuando la cancha ya no está da un error claro, no un 500', async () => {
      const startsAt = localToInstant('2030-01-10', h(20), TZ);
      const insert = insertBooking(
        ds,
        {
          clubId: club.id,
          courtId: doomed.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3_600_000),
          source: 'manual',
          kind: 'block',
        },
        club.name,
      );
      expect(isApiError(await insert.catch((e: unknown) => e), 'SLOT_NOT_OFFERED')).toBe(true);
    });
  });
});
