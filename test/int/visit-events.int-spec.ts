/**
 * Métricas del embudo por HTTP: la web manda eventos anónimos, el equipo ve los números por club y lo viejo se borra.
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
import { addLocalDays, instantToLocalDate } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import type { RecordVisitDto } from '@/funnel/funnel.dto';
import { VisitEvent } from '@/funnel/visit-event.entity';
import { MAX_EVENTS_PER_CLUB_DAY, VISIT_RETENTION_DAYS, VisitEventsService } from '@/funnel/visit-events.service';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'soporte@test-embudo.test';
const SLUGS = ['test-embudo', 'test-embudo-otro', 'test-embudo-suspendido'];

describe('Métricas del embudo', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  let cookie = '';

  const http = () => request(app.getHttpServer());
  const admin = (path: string) => http().get(path).set('Cookie', cookie);
  const body = (names: string[], extra: object = {}) => ({
    visitId: randomUUID(),
    device: 'mobile',
    events: names.map((name, seq) => ({ seq, name, elapsedSeconds: seq * 3 })),
    ...extra,
  });
  const send = (slug: string, payload: object) => http().post(`/public/clubs/${slug}/visit-events`).send(payload);
  const saved = (visitId: string) => ds.getRepository(VisitEvent).find({ where: { visitId }, order: { seq: 'ASC' } });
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
    club = await clubs.save({ name: 'Club Embudo', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    await clubs.save({ name: 'Frenado', slug: SLUGS[2], address: '-', city: '-', lifecycle: 'suspended' });
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    await ds.getRepository(User).save({ email: EMAIL, name: 'Soporte', passwordHash, platformRole: 'support' });
    cookie = (await adminLogin(http, EMAIL, PASSWORD)).cookie;
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  beforeEach(() => ds.getRepository(VisitEvent).delete({ clubId: In([club.id, other.id]) }));

  it('guarda la visita con el día local del club, y un reintento no cuenta dos veces', async () => {
    // `times_view` ya no lo manda la web, pero se acepta: una pestaña abierta con la versión vieja no pierde el envío.
    const payload = body(['club_view', 'times_view']);
    for (let i = 0; i < 2; i++) expect((await send(club.slug, payload)).status).toBe(202);
    const rows = await saved(payload.visitId);
    expect(rows.map((r) => r.name)).toEqual(['club_view', 'times_view']);
    expect(rows[0].day).toBe(instantToLocalDate(new Date(), club.timezone));
  });

  it('el motivo solo se guarda con un error al confirmar', async () => {
    const payload = body([], {
      events: [
        { seq: 0, name: 'club_view', detail: 'captcha', elapsedSeconds: 0 },
        { seq: 1, name: 'confirm_error', detail: 'slot_taken', elapsedSeconds: 9 },
      ],
    });
    await send(club.slug, payload);
    expect((await saved(payload.visitId)).map((r) => r.detail)).toEqual([null, 'slot_taken']);
  });

  it('el turno buscado (día de la semana y hora, nunca la fecha) solo se guarda en los eventos que lo usan', async () => {
    const at = { wantedDay: 4, wantedHour: 21 };
    const payload = body([], {
      events: [
        { seq: 0, name: 'club_view', elapsedSeconds: 0, ...at },
        { seq: 1, name: 'no_slots', elapsedSeconds: 2, ...at },
        { seq: 2, name: 'slot_selected', elapsedSeconds: 4, ...at },
        { seq: 3, name: 'confirm_error', detail: 'bad_phone', elapsedSeconds: 6, ...at },
        { seq: 4, name: 'confirm_error', detail: 'slot_taken', elapsedSeconds: 8, ...at },
        { seq: 5, name: 'slot_selected', elapsedSeconds: 9 },
      ],
    });
    expect((await send(club.slug, payload)).status).toBe(202);
    expect((await saved(payload.visitId)).map((r) => [r.name, r.wantedDay, r.wantedHour])).toEqual([
      ['club_view', null, null],
      ['no_slots', 4, null],
      ['slot_selected', 4, 21],
      ['confirm_error', null, null],
      ['confirm_error', 4, 21],
      ['slot_selected', null, null],
    ]);
  });

  it('si la visita reservó, borra el día y la hora de los horarios que eligió (también si el booked llega antes)', async () => {
    const at = { wantedDay: 4, wantedHour: 21 };
    const visitId = randomUUID();
    const ev = (seq: number, name: string, extra: object = {}) => ({ seq, name, elapsedSeconds: seq, ...extra });
    // El primer horario se ocupó al confirmar; eligió otro y reservó.
    await send(club.slug, { visitId, device: 'mobile', events: [ev(0, 'slot_selected', at)] });
    await send(club.slug, {
      visitId,
      device: 'mobile',
      events: [
        ev(1, 'confirm_error', { detail: 'slot_taken', ...at }),
        ev(2, 'slot_selected', { ...at, wantedHour: 22 }),
      ],
    });
    await send(club.slug, { visitId, device: 'mobile', events: [ev(3, 'booked')] });
    expect((await saved(visitId)).map((r) => [r.name, r.wantedDay, r.wantedHour])).toEqual([
      ['slot_selected', null, null],
      ['confirm_error', 4, 21],
      ['slot_selected', null, null],
      ['booked', null, null],
    ]);

    // Un envío que había fallado llega después del booked: tampoco queda.
    const late = randomUUID();
    await send(club.slug, { visitId: late, device: 'mobile', events: [ev(1, 'booked')] });
    await send(club.slug, { visitId: late, device: 'mobile', events: [ev(0, 'slot_selected', at)] });
    expect((await saved(late)).map((r) => [r.name, r.wantedDay, r.wantedHour])).toEqual([
      ['slot_selected', null, null],
      ['booked', null, null],
    ]);
  });

  it('rechaza un día o una hora fuera de rango', async () => {
    const one = { seq: 0, name: 'slot_selected', elapsedSeconds: 0 };
    for (const wrong of [
      { wantedDay: 7 },
      { wantedDay: -1 },
      { wantedHour: 24 },
      { wantedHour: 21.5 },
      { wantedDay: 'jueves' },
    ]) {
      expect(
        (await send(club.slug, body([], { events: [{ ...one, wantedDay: 4, wantedHour: 21, ...wrong }] }))).status,
      ).toBe(400);
    }
  });

  it('rechaza lo que no está en las listas, los campos de más y los envíos enormes', async () => {
    const one = { seq: 0, name: 'club_view', elapsedSeconds: 0 };
    const bad = [
      body(['inventado']),
      body(['club_view'], { phone: '11 6000-7777' }),
      body([], { events: [{ ...one, name: 'confirm_error', detail: 'Juan Pérez' }] }),
      body([], { events: [{ ...one, startsAt: '2026-12-01' }] }),
      body([], { events: [] }),
      body([], { events: [[]] }),
      body([], { events: [[one]] }),
      body(Array<string>(21).fill('day_changed')),
      body(['club_view'], { visitId: 'juan' }),
      body(['club_view'], { device: 'iPhone de Juan' }),
    ];
    for (const payload of bad) expect((await send(club.slug, payload)).status).toBe(400);
    expect(await ds.getRepository(VisitEvent).countBy({ clubId: club.id })).toBe(0);
  });

  it('un envío con miles de eventos se rechaza sin validarlos todos', async () => {
    const r = await send(club.slug, body([], { events: Array(30_000).fill({}) }));
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body).length).toBeLessThan(5000);
  });

  it('pasado el tope diario de un club descarta lo que llega, sin frenar a otro club ni al día siguiente', async () => {
    const service = new VisitEventsService(ds.getRepository(VisitEvent));
    const now = new Date();
    const record = (c: Club, at = now) =>
      service.record(c, body(Array<string>(20).fill('day_changed')) as RecordVisitDto, at);
    for (let i = 0; i < MAX_EVENTS_PER_CLUB_DAY / 20 + 2; i++) await record(club);
    const count = (c: Club) => ds.getRepository(VisitEvent).countBy({ clubId: c.id });
    expect(await count(club)).toBe(MAX_EVENTS_PER_CLUB_DAY);
    await record(other);
    expect(await count(other)).toBe(20);
    await record(club, new Date(now.getTime() + 86_400_000));
    expect(await count(club)).toBe(MAX_EVENTS_PER_CLUB_DAY + 20);
  });

  it('un club inexistente o suspendido no registra visitas', async () => {
    expect((await send('test-embudo-no-existe', body(['club_view']))).status).toBe(404);
    expect((await send(SLUGS[2], body(['club_view']))).status).toBe(410);
  });

  it('borra lo que tiene más de 90 días y deja lo demás', async () => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const row = (days: number) => ({
      clubId: club.id,
      visitId: randomUUID(),
      seq: 0,
      day: addLocalDays(today, -days),
      device: 'mobile' as const,
      name: 'club_view' as const,
      detail: null,
      elapsedSeconds: 0,
    });
    await ds.getRepository(VisitEvent).insert([row(VISIT_RETENTION_DAYS), row(VISIT_RETENTION_DAYS + 1)]);
    await app.get(VisitEventsService).deleteOld(now);
    const left = await ds.getRepository(VisitEvent).findBy({ clubId: club.id });
    expect(left.map((r) => r.day)).toEqual([addLocalDays(today, -VISIT_RETENTION_DAYS)]);
  });

  describe('lo que ve el equipo', () => {
    beforeEach(async () => {
      // Una visita vieja, con el paso "entró a los horarios": cuenta igual que las nuevas.
      await send(club.slug, body(['club_view', 'times_view']));
      await send(club.slug, body(['club_view', 'day_changed'], { device: 'desktop' }));
      await send(club.slug, body(['club_view', 'slot_selected', 'confirm_view', 'confirm_tapped', 'booked']));
      await send(other.slug, body(['club_view']));
    });

    it('una fila por club, sin mezclar visitas entre clubes', async () => {
      const r = await admin('/admin/stats/funnel');
      expect(r.status).toBe(200);
      const row = (id: string) => r.body.clubs.find((c: { id: string }) => c.id === id);
      expect(row(club.id)).toMatchObject({ visits: 3, booked: 1, biggestLoss: { step: 'club_view', lost: 2 } });
      expect(row(other.id)).toMatchObject({ visits: 1, booked: 0, biggestLoss: { step: 'club_view', lost: 1 } });
    });

    it('separa visitas y reservas de celular y de computadora, sumando todos los clubes', async () => {
      // Una visita que reserva dos veces cuenta una visita y dos reservas.
      await send(other.slug, body(['club_view', 'booked', 'booked'], { device: 'desktop' }));
      type Row = { device: string; visits: number; booked: number; bookings: number };
      const devices = async (query = ''): Promise<Row[]> => (await admin(`/admin/stats/funnel${query}`)).body.devices;
      // La base local puede tener visitas de otros clubes: se mide la diferencia con y sin las de este test.
      const withTest = await devices();
      await ds.getRepository(VisitEvent).delete({ clubId: In([club.id, other.id]) });
      const without = await devices();
      const diff = withTest.map((d, i) => ({
        device: d.device,
        visits: d.visits - without[i].visits,
        booked: d.booked - without[i].booked,
        bookings: d.bookings - without[i].bookings,
      }));
      expect(diff).toEqual([
        { device: 'mobile', visits: 3, booked: 1, bookings: 1 },
        { device: 'desktop', visits: 2, booked: 1, bookings: 2 },
      ]);
      expect((await devices('?period=last_month')).map((d) => d.device)).toEqual(['mobile', 'desktop']);
    });

    it('cuenta por semana cuántas visitas vieron la oferta de cuenta, la tocaron y volvieron con la cuenta', async () => {
      type Week = { week: string; views: number; tapped: number; ready: number };
      const current = async (): Promise<Week> => {
        const r = await admin('/admin/stats/account-offer');
        expect(r.status).toBe(200);
        expect(r.body.weeks).toHaveLength(8);
        return r.body.weeks.at(-1);
      };
      // La base local puede tener visitas de otros clubes: se mide la diferencia con y sin las de este test.
      const without = await current();
      const offer = ['booked', 'account_offer_view', 'account_offer_view', 'account_offer_tapped', 'account_ready'];
      await send(club.slug, body(offer));
      await send(other.slug, body(['booked', 'account_offer_view']));
      const withTest = await current();
      expect({
        views: withTest.views - without.views,
        tapped: withTest.tapped - without.tapped,
        ready: withTest.ready - without.ready,
      }).toEqual({ views: 2, tapped: 1, ready: 1 });
      expect((await http().get('/admin/stats/account-offer')).status).toBe(401);
    });

    it('el detalle da los pasos, y se puede separar celular de computadora', async () => {
      const visits = async (query: string) => {
        const r = await admin(`/admin/clubs/${club.id}/funnel${query}`);
        expect(r.status).toBe(200);
        return r.body.steps.map((s: { visits: number }) => s.visits);
      };
      expect(await visits('')).toEqual([3, 1, 1, 1, 1]);
      expect(await visits('?device=mobile')).toEqual([2, 1, 1, 1, 1]);
      expect(await visits('?device=desktop&period=this_month')).toEqual([1, 0, 0, 0, 0]);
      expect(await visits('?period=last_month')).toEqual([0, 0, 0, 0, 0]);
    });

    it('compara con las reservas web reales y no devuelve el identificador de las visitas', async () => {
      const r = await admin(`/admin/clubs/${club.id}/funnel`);
      expect(r.body).toMatchObject({ measuredBookings: 1, webBookings: 0 });
      expect(JSON.stringify(r.body)).not.toMatch(/visitId|visit_id/);
    });

    it('si la medición se corta, las reservas web reales la delatan; las de antes de medir no cuentan', async () => {
      const court = await ds
        .getRepository(Court)
        .save({ clubId: other.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
      const customer = await ds
        .getRepository(Customer)
        .save({ clubId: other.id, name: 'Lucas Ferreyra', phoneE164: '+5491155550003' });
      const startsAt = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000);
      await ds.getRepository(Booking).save({
        clubId: other.id,
        courtId: court.id,
        customerId: customer.id,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3_600_000),
        kind: 'booking',
        status: 'confirmed',
        source: 'web',
        price: 30000,
      });
      const control = async () => {
        const { body: b } = await admin(`/admin/clubs/${other.id}/funnel`);
        return { visits: b.visits, webBookings: b.webBookings };
      };
      const events = ds.getRepository(VisitEvent);
      const today = instantToLocalDate(new Date(), other.timezone);
      await events.update({ clubId: other.id }, { day: addLocalDays(today, -60) });
      expect(await control()).toEqual({ visits: 0, webBookings: 1 });
      await events.delete({ clubId: other.id });
      expect(await control()).toEqual({ visits: 0, webBookings: 0 });
    });

    it('sin sesión del equipo no entra; período, dispositivo o club inválidos dan error', async () => {
      expect((await http().get('/admin/stats/funnel')).status).toBe(401);
      expect((await http().get(`/admin/clubs/${club.id}/funnel`)).status).toBe(401);
      expect((await admin('/admin/stats/funnel?period=siempre')).status).toBe(400);
      expect((await admin(`/admin/clubs/${club.id}/funnel?device=tele`)).status).toBe(400);
      expect((await admin(`/admin/clubs/${randomUUID()}/funnel`)).status).toBe(404);
    });
  });
});
