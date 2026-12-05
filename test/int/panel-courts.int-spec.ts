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
import { AppModule } from '@/app.module';
import { localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { PanelBookingsService } from '@/bookings/panel-bookings.service';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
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

  it('una cancha de otro club no existe para este panel', async () => {
    expect((await as('owner').put(`${courts()}/${otherCourt.id}`, body())).status).toBe(404);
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
});
