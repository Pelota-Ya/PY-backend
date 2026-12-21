/**
 * Demanda no atendida en el admin: días llenos, turnos que se ocuparon al confirmar y visitas que se fueron sin
 * reservar, por club, con el día y la hora buscados.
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
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import type { ConfirmError, VisitEventName } from '@/funnel/core/events';
import { VisitEvent } from '@/funnel/visit-event.entity';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'soporte@test-demanda.test';
const SLUGS = ['test-demanda', 'test-demanda-tranquilo', 'test-demanda-contacto'];
const TZ = 'America/Argentina/Buenos_Aires';

type Ev = [VisitEventName, { detail?: ConfirmError; wantedDay?: number; wantedHour?: number }?];

describe('Demanda no atendida en el admin', () => {
  let app: INestApplication;
  let ds: DataSource;
  let busy: Club;
  let calm: Club;
  let lead: Club;
  let cookie = '';
  let today = '';

  const http = () => request(app.getHttpServer());
  const admin = (path: string) => http().get(path).set('Cookie', cookie);
  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: EMAIL });
  };

  /** Una visita anónima con sus eventos en orden, `daysAgo` días antes de hoy (hora del club). */
  async function visit(club: Club, events: Ev[], daysAgo = 1) {
    const visitId = randomUUID();
    await ds.getRepository(VisitEvent).insert(
      events.map(([name, extra = {}], seq) => ({
        clubId: club.id,
        visitId,
        seq,
        day: addLocalDays(today, -daysAgo),
        device: 'mobile' as const,
        name,
        detail: extra.detail ?? null,
        elapsedSeconds: seq,
        wantedDay: extra.wantedDay ?? null,
        wantedHour: extra.wantedHour ?? null,
      })),
    );
  }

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
    const base = { address: '-', city: '-', timezone: TZ };
    busy = await clubs.save({ ...base, name: 'Club Lleno', slug: SLUGS[0], lifecycle: 'active' });
    calm = await clubs.save({ ...base, name: 'Club Tranquilo', slug: SLUGS[1], lifecycle: 'pilot' });
    lead = await clubs.save({ ...base, name: 'Club Contacto', slug: SLUGS[2], lifecycle: 'lead' });
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    await ds.getRepository(User).save({ email: EMAIL, name: 'Soporte', passwordHash, platformRole: 'support' });
    cookie = (await adminLogin(http, EMAIL, PASSWORD)).cookie;
    today = instantToLocalDate(new Date(), TZ);

    const thu = { wantedDay: 4 };
    const thu21 = { wantedDay: 4, wantedHour: 21 };
    // Tres visitas encontraron el jueves lleno; una de ellas lo miró dos veces (cuenta una).
    await visit(busy, [['club_view'], ['times_view'], ['no_slots', thu], ['day_changed'], ['no_slots', thu]]);
    await visit(busy, [['times_view'], ['no_slots', thu]]);
    await visit(busy, [['times_view'], ['no_slots', { wantedDay: 5 }]]);
    // Dos se quedaron sin el jueves 21 al confirmar; una eligió otro y reservó. Como la visita reservó, sus horarios
    // elegidos llegan sin día ni hora (la API los borra): el turno ocupado sí queda.
    await visit(busy, [
      ['times_view'],
      ['slot_selected', thu21],
      ['confirm_error', { detail: 'slot_taken', ...thu21 }],
    ]);
    await visit(busy, [
      ['times_view'],
      ['slot_selected'],
      ['confirm_error', { detail: 'slot_taken', ...thu21 }],
      ['slot_selected'],
      ['booked'],
    ]);
    // Un error que no es de turno ocupado no suma.
    await visit(busy, [['times_view'], ['confirm_error', { detail: 'bad_phone' }]]);
    // Una visita de una web vieja, sin el turno buscado: cuenta en los totales, no en las celdas.
    await visit(busy, [['times_view'], ['no_slots']]);
    // Fuera de las últimas 4 semanas: no cuenta.
    await visit(busy, [['times_view'], ['no_slots', thu]], 40);
    // Club tranquilo: vio horarios y reservó.
    await visit(calm, [['times_view'], ['slot_selected', { wantedDay: 2, wantedHour: 20 }], ['booked']]);
    await visit(lead, [['times_view'], ['no_slots', thu]]);
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('por club: días llenos, turnos ocupados al confirmar y los que se fueron, con el día y la hora', async () => {
    const r = await admin('/admin/stats/demand');
    expect(r.status).toBe(200);
    expect(r.body.period).toBe('last_4_weeks');
    const item = r.body.clubs.find((c: { id: string }) => c.id === busy.id);
    expect(item).toMatchObject({
      timesVisits: 7,
      leftWithoutBooking: 6,
      fullDayVisits: 4,
      slotTaken: 2,
      from: addLocalDays(today, -27),
      to: today,
      measuredSince: addLocalDays(today, -1),
      fullDays: [
        { dayOfWeek: 4, visits: 2 },
        { dayOfWeek: 5, visits: 1 },
      ],
      takenSlots: [{ dayOfWeek: 4, hour: 21, visits: 2 }],
      wantedSlots: [{ dayOfWeek: 4, hour: 21, visits: 1 }],
    });
  });

  it('solo pilotos y activos; primero el que más demanda perdió; un club sin visitas da ceros', async () => {
    const r = await admin('/admin/stats/demand?period=this_month');
    expect(r.status).toBe(200);
    const ids: string[] = r.body.clubs.map((c: { id: string }) => c.id);
    expect(ids).not.toContain(lead.id);
    expect(ids.indexOf(busy.id)).toBeLessThan(ids.indexOf(calm.id));
    const calmItem = r.body.clubs.find((c: { id: string }) => c.id === calm.id);
    expect(calmItem).toMatchObject({
      leftWithoutBooking: 0,
      fullDayVisits: 0,
      slotTaken: 0,
      fullDays: [],
      takenSlots: [],
    });
  });

  it('no devuelve el identificador de las visitas', async () => {
    const body = JSON.stringify((await admin('/admin/stats/demand')).body);
    expect(body).not.toContain('visitId');
  });

  it('sin sesión del equipo no entra; un período inválido da error', async () => {
    expect((await http().get('/admin/stats/demand')).status).toBe(401);
    expect((await admin('/admin/stats/demand?period=siempre')).status).toBe(400);
  });
});
