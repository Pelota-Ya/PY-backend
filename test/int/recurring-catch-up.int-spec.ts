/**
 * Integración contra Postgres real: la pasada de turnos fijos que se corre al arrancar la API y el aviso de
 * `/health/jobs`. Crea su propio club y lo borra al terminar.
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import {
  type MaterializeResult,
  RecurringMaterializerService,
} from '@/recurring-bookings/recurring-materializer.service';

const SLUG = 'test-int-ponerse-al-dia';
const HOUR = 3600_000;
const EMPTY: MaterializeResult = { created: 0, alreadyExisted: 0, blocked: 0, conflicts: [], failedRules: [] };

describe('Ponerse al día con los turnos fijos (Postgres)', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  let svc: RecurringMaterializerService;
  let club: Club;
  let rule: RecurringBooking;

  // Una app por test: la última pasada se guarda en memoria, y así cada uno arranca como una API recién levantada.
  beforeEach(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    svc = app.get(RecurringMaterializerService);
    await ds.getRepository(Club).delete({ slug: SLUG });
    club = await ds
      .getRepository(Club)
      .save({ name: 'Club Al Día', slug: SLUG, address: '-', city: '-', lifecycle: 'pilot' });
    const court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    const customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Juan', phoneE164: '+5491155551234' });
    rule = await ds.getRepository(RecurringBooking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: customer.id,
      label: 'Los del laburo',
      dayOfWeek: 2,
      startMinute: 21 * 60,
      durationMinutes: 60,
      price: 38000,
      startsOn: '2026-11-30',
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await ds.getRepository(Club).delete({ slug: SLUG });
    await app.close();
  });

  const health = () => request(app.getHttpServer()).get('/health/jobs');
  const booked = () => ds.getRepository(Booking).count({ where: { recurringBookingId: rule.id } });
  /** La base de desarrollo tiene otros clubes: la pasada real se acota al del test. */
  const onlyThisClub = () => {
    const real = svc.materialize.bind(svc);
    jest.spyOn(svc, 'materialize').mockImplementation((now) => real(now, { clubId: club.id }));
  };

  it('crea los turnos fijos que faltaban, y si ya estaban no los duplica', async () => {
    onlyThisClub();
    const now = new Date('2026-11-30T10:00:00-03:00');
    await svc.runAll(now);
    expect(await booked()).toBe(4); // martes 1, 8, 15 y 22 de diciembre
    await svc.runAll(now);
    expect(await booked()).toBe(4);
  });

  it('avisa si pasaron más de 26 horas sin correr', async () => {
    jest.spyOn(svc, 'materialize').mockResolvedValue(EMPTY);
    expect((await health()).status).toBe(503); // todavía no corrió ninguna
    await svc.runAll(new Date(Date.now() - 25 * HOUR));
    expect((await health()).status).toBe(200);
    await svc.runAll(new Date(Date.now() - 27 * HOUR));
    const late = await health();
    expect(late.status).toBe(503);
    expect((late.body as { code: string }).code).toBe('JOBS_STALE');
  });

  it('avisa si la pasada falló, entera o en un turno fijo, y se recupera con la siguiente', async () => {
    const run = jest.spyOn(svc, 'materialize');
    run.mockRejectedValueOnce(new Error('sin base'));
    await expect(svc.runAll()).resolves.toBeUndefined();
    expect((await health()).status).toBe(503);

    run.mockResolvedValueOnce({ ...EMPTY, failedRules: [rule.id] });
    await svc.runAll();
    expect((await health()).status).toBe(503);

    run.mockResolvedValueOnce(EMPTY);
    await svc.runAll();
    expect((await health()).status).toBe(200);
  });

  it('un job atrasado no hace que el hosting dé por caída a la API', async () => {
    expect((await request(app.getHttpServer()).get('/health')).status).toBe(200);
  });
});
