/**
 * Semana y mes de la agenda del panel, por HTTP: cada día de la semana es igual a la agenda de ese día, y el mes
 * cuenta turnos y huecos libres con el mismo criterio que el resumen del día. Crea sus clubes y los borra al terminar.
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
import { PanelAgendaService } from '@/bookings/panel-agenda.service';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const PASSWORD = 'una-clave-de-prueba';
const SLUGS = ['test-agenda-rango', 'test-agenda-rango-otro', 'test-agenda-rango-fijo'];
const EMAIL = 'staff@test-agenda-rango.test';
const at = (date: string, hhmm: string) =>
  localToInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);

/** Todos los días 18:00–01:00 (cruza la medianoche); con turnos de 60, 7 por jornada. */
const everyNight = (courtId: string) =>
  [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
    courtId,
    dayOfWeek,
    startMinute: 18 * 60,
    endMinute: 60,
    price: 30000,
  }));

describe('Panel: agenda por semana y por mes', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  let court: Court;
  let cookie = '';
  // Fechas relativas a hoy (los endpoints usan el reloj real): la semana que viene, lejos de los bordes de "pasado".
  const today = instantToLocalDate(new Date(), TZ);
  const nextWeek = addLocalDays(today, 7);

  const http = () => request(app.getHttpServer());
  const get = (path: string) => http().get(path).set('Cookie', cookie);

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
    club = await clubs.save({ name: 'Club Rango', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    court = await ds.getRepository(Court).save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    await ds.getRepository(PriceRule).save(everyNight(court.id));

    const customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Juan', phoneE164: '+5491155550001' });
    const book = (from: Date, to: Date, extra: Partial<Booking> = {}) =>
      ds.getRepository(Booking).save({
        clubId: club.id,
        courtId: court.id,
        startsAt: from,
        endsAt: to,
        kind: 'booking',
        source: 'manual',
        status: 'confirmed',
        ...(extra.kind === 'block' ? { blockReason: 'Lluvia' } : { customerId: customer.id }),
        ...extra,
      } as Partial<Booking>);
    // En `nextWeek`: confirmada 19, pendiente 20, cancelada 21 (no cuenta ni ocupa), bloqueo 22, madrugada 00:00.
    await book(at(nextWeek, '19:00'), at(nextWeek, '20:00'));
    await book(at(nextWeek, '20:00'), at(nextWeek, '21:00'), { source: 'web', status: 'pending_approval' });
    await book(at(nextWeek, '21:00'), at(nextWeek, '22:00'), { status: 'cancelled' });
    await book(at(nextWeek, '22:00'), at(nextWeek, '23:00'), { kind: 'block' });
    await book(at(addLocalDays(nextWeek, 1), '00:00'), at(addLocalDays(nextWeek, 1), '01:00'));

    const user = await ds
      .getRepository(User)
      .save({ email: EMAIL, name: 'staff', passwordHash: await bcrypt.hash(PASSWORD, 4) });
    await ds.getRepository(ClubMember).save({ clubId: club.id, userId: user.id, role: 'staff' });
    const r = await http().post('/auth/login').send({ email: EMAIL, password: PASSWORD });
    cookie = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  describe('semana', () => {
    it('va de lunes a domingo y cada día es igual a la agenda de ese día', async () => {
      const r = await get(`/clubs/${club.id}/agenda/week?date=${nextWeek}`).expect(200);
      expect(r.body.days).toHaveLength(7);
      expect(r.body.timezone).toBe(TZ);
      expect(r.body.from).toBe(r.body.days[0].date);
      expect(r.body.to).toBe(r.body.days[6].date);
      expect(new Date(`${r.body.from}T12:00:00Z`).getUTCDay()).toBe(1);
      expect(r.body.days.map((d: { date: string }) => d.date)).toContain(nextWeek);
      for (const d of r.body.days) {
        const one = await get(`/clubs/${club.id}/agenda?date=${d.date}`).expect(200);
        const { timezone: _tz, ...day } = one.body;
        expect(d).toEqual(day);
      }
    });

    it('la madrugada queda en el día en que abrió la franja', async () => {
      const r = await get(`/clubs/${club.id}/agenda/week?date=${nextWeek}`).expect(200);
      const day = r.body.days.find((d: { date: string }) => d.date === nextWeek);
      const starts = day.bookings.map((b: { startsAt: string }) => b.startsAt);
      expect(starts).toContain(at(addLocalDays(nextWeek, 1), '00:00').toISOString());
    });
  });

  describe('mes', () => {
    it('cuenta turnos y huecos libres de cada día como el resumen del día', async () => {
      const month = nextWeek.slice(0, 7);
      const r = await get(`/clubs/${club.id}/agenda/month?month=${month}`).expect(200);
      expect(r.body.month).toBe(month);
      expect(r.body.days[0].date).toBe(`${month}-01`);
      const d = r.body.days.find((x: { date: string }) => x.date === nextWeek);
      // Turnos: confirmada, pendiente y la de la madrugada (no la cancelada ni el bloqueo).
      // Libres: 7 de la jornada menos 19, 20, 22 y 00 (la cancelada de las 21 libera su hueco).
      expect(d).toEqual({ date: nextWeek, bookings: 3, free: 3, open: true });
    });

    it('un día pasado no tiene huecos libres y uno sin franjas está cerrado', async () => {
      const svc = app.get(PanelAgendaService);
      const empty = await ds
        .getRepository(Court)
        .save({ clubId: other.id, name: 'Sin horarios', sportCode: 'padel', slotMinutes: 60 });
      const later = new Date(at(addLocalDays(nextWeek, 2), '12:00'));
      const days = await svc.month(club, nextWeek.slice(0, 7), later);
      expect(days.find((x) => x.date === nextWeek)).toMatchObject({ bookings: 3, free: 0, open: true });
      const closed = await svc.month(other, nextWeek.slice(0, 7), later);
      expect(closed.every((x) => !x.open && x.free === 0 && x.bookings === 0)).toBe(true);
      await ds.getRepository(Court).delete({ id: empty.id });
    });

    it('la madrugada del 1° es del mes anterior y no cuenta reservas de otro club', async () => {
      const svc = app.get(PanelAgendaService);
      const save = (clubId: string, courtId: string, customerId: string, startsAt: Date) =>
        ds.getRepository(Booking).save({
          clubId,
          courtId,
          customerId,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3_600_000),
          kind: 'booking',
          source: 'manual',
          status: 'confirmed',
        } as Partial<Booking>);
      // Club propio: las fechas de esta prueba son fijas y las de `club` dependen de hoy, así que un día se pisaban.
      const fixed = await ds
        .getRepository(Club)
        .save({ name: 'Fechas fijas', slug: SLUGS[2], address: '-', city: '-', lifecycle: 'pilot' });
      const fixedCourt = await ds
        .getRepository(Court)
        .save({ clubId: fixed.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
      await ds.getRepository(PriceRule).save(everyNight(fixedCourt.id));
      const juan = await ds
        .getRepository(Customer)
        .save({ clubId: fixed.id, name: 'Juan', phoneE164: '+5491155550001' });
      // 00:00 del 1/1: jornada del 31/12. 00:00 del 1/2: jornada del 31/1.
      await save(fixed.id, fixedCourt.id, juan.id, at('2027-01-01', '00:00'));
      await save(fixed.id, fixedCourt.id, juan.id, at('2027-02-01', '00:00'));
      // Otro club, misma fecha: no se mezcla.
      const otherCourt = await ds
        .getRepository(Court)
        .save({ clubId: other.id, name: 'Ajena', sportCode: 'futbol5', slotMinutes: 60 });
      const ana = await ds.getRepository(Customer).save({ clubId: other.id, name: 'Ana', phoneE164: '+5491155550002' });
      await save(other.id, otherCourt.id, ana.id, at('2027-01-15', '20:00'));

      const days = await svc.month(fixed, '2027-01', new Date('2026-12-15T12:00:00-03:00'));
      const on = (date: string) => days.find((x) => x.date === date);
      expect(days).toHaveLength(31);
      expect(on('2027-01-01')).toEqual({ date: '2027-01-01', bookings: 0, free: 7, open: true });
      expect(on('2027-01-31')).toEqual({ date: '2027-01-31', bookings: 1, free: 6, open: true });
      expect(on('2027-01-15')).toMatchObject({ bookings: 0, free: 7 });
      await ds.getRepository(Court).delete({ id: otherCourt.id });
    });

    it('trae todos los días del mes', async () => {
      const r = await get(`/clubs/${club.id}/agenda/month?month=2027-02`).expect(200);
      expect(r.body.days).toHaveLength(28);
    });
  });

  it.each(['2026-12-01', '2026-12-31'])(
    'el mes llega 12 meses para cada lado, sea el día que sea (%s)',
    async (day) => {
      const svc = app.get(PanelAgendaService);
      const now = new Date(`${day}T12:00:00-03:00`);
      await expect(svc.month(club, '2025-12', now)).resolves.toHaveLength(31);
      await expect(svc.month(club, '2027-12', now)).resolves.toHaveLength(31);
      await expect(svc.month(club, '2025-11', now)).rejects.toMatchObject({ response: { code: 'OUT_OF_RANGE' } });
      await expect(svc.month(club, '2028-01', now)).rejects.toMatchObject({ response: { code: 'OUT_OF_RANGE' } });
    },
  );

  describe('errores y acceso', () => {
    it.each([
      ['semana con fecha inválida', 'week?date=2026-02-30', 400, 'BAD_DATE'],
      ['semana muy lejana', 'week?date=2035-01-01', 422, 'OUT_OF_RANGE'],
      ['mes muy lejano', 'month?month=2035-01', 422, 'OUT_OF_RANGE'],
      ['mes muy viejo', 'month?month=2020-01', 422, 'OUT_OF_RANGE'],
    ])('%s', async (_name, path, status, code) => {
      const r = await get(`/clubs/${club.id}/agenda/${path}`).expect(status);
      expect(r.body.code).toBe(code);
    });

    it.each(['month?month=12-2026', 'month?month=2026-13', 'month?month=2026-00', 'week'])(
      'rechaza un formato mal armado (%s)',
      async (path) => {
        await get(`/clubs/${club.id}/agenda/${path}`).expect(400);
      },
    );

    it('un encargado de otro club recibe 404', async () => {
      await get(`/clubs/${other.id}/agenda/week?date=${nextWeek}`).expect(404);
      await get(`/clubs/${other.id}/agenda/month?month=${nextWeek.slice(0, 7)}`).expect(404);
    });

    it('sin sesión, 401', async () => {
      await http().get(`/clubs/${club.id}/agenda/week?date=${nextWeek}`).expect(401);
    });
  });
});
