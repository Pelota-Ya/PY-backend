/**
 * Ocupación de los clubes en el Inicio del admin: turnos vendidos sobre turnos ofrecidos, por club y por cancha.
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
import { Booking, type BookingStatus } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'soporte@test-ocupacion.test';
const SLUGS = ['test-ocupacion', 'test-ocupacion-vacio', 'test-ocupacion-contacto'];
const TZ = 'America/Argentina/Buenos_Aires';

interface Item {
  id: string;
  current: { openSlots: number; bookedSlots: number; occupancy: number };
  previous: { openSlots: number; bookedSlots: number; occupancy: number };
  courts: { name: string; openSlots: number; bookedSlots: number }[];
  busiestSlots: { dayOfWeek: number; hour: number; occupancy: number }[];
  quietestSlots: { dayOfWeek: number; hour: number; occupancy: number }[];
}

describe('Ocupación de los clubes en el admin', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let empty: Club;
  let lead: Club;
  let court: Court;
  let cookie = '';
  let today = '';

  const http = () => request(app.getHttpServer());
  const admin = (path: string) => http().get(path).set('Cookie', cookie);
  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: EMAIL });
  };

  /** Un turno de una hora en la cancha del club, ese día local a esa hora. */
  async function book(
    day: string,
    hour: number,
    status: BookingStatus = 'completed',
    kind: 'booking' | 'block' = 'booking',
  ) {
    const customer = await ds.getRepository(Customer).findOneByOrFail({ clubId: club.id });
    const startsAt = localToInstant(day, hour * 60, TZ);
    await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: kind === 'block' ? null : customer.id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 3_600_000),
      kind,
      status,
      source: 'web',
      price: 30000,
    });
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
    club = await clubs.save({ ...base, name: 'Club Ocupación', slug: SLUGS[0], lifecycle: 'active' });
    // En piloto pero sin canchas: no ofreció turnos.
    empty = await clubs.save({ ...base, name: 'Club Sin Canchas', slug: SLUGS[1], lifecycle: 'pilot' });
    // Todavía es un contacto: no se mide.
    lead = await clubs.save({ ...base, name: 'Club Contacto', slug: SLUGS[2], lifecycle: 'lead' });
    court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });
    // Abre todos los días de 20 a 22: dos turnos por día.
    await ds.getRepository(PriceRule).save(
      Array.from({ length: 7 }, (_, dayOfWeek) => ({
        courtId: court.id,
        dayOfWeek,
        startMinute: 20 * 60,
        endMinute: 22 * 60,
        price: 30000,
      })),
    );
    await ds.getRepository(Customer).save({ clubId: club.id, name: 'Lucas Ferreyra', phoneE164: '+5491155550004' });
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    await ds.getRepository(User).save({ email: EMAIL, name: 'Soporte', passwordHash, platformRole: 'support' });
    cookie = (await adminLogin(http, EMAIL, PASSWORD)).cookie;
    today = instantToLocalDate(new Date(), TZ);

    // Últimas 4 semanas: 3 vendidos (un faltazo también ocupó la cancha).
    await book(addLocalDays(today, -3), 20);
    await book(addLocalDays(today, -3), 21, 'no_show');
    await book(addLocalDays(today, -10), 21);
    // No ocupan: cancelado y pendiente. El bloqueo saca ese turno de los ofrecidos.
    await book(addLocalDays(today, -4), 20, 'cancelled');
    await book(addLocalDays(today, -5), 20, 'pending_approval');
    await book(addLocalDays(today, -6), 21, 'confirmed', 'block');
    // Las 4 semanas anteriores: 1 vendido.
    await book(addLocalDays(today, -30), 21);
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('turnos vendidos sobre ofrecidos, por club y por cancha, contra el período anterior', async () => {
    const r = await admin('/admin/stats/occupancy');
    expect(r.status).toBe(200);
    expect(r.body.period).toBe('last_4_weeks');
    const item: Item = r.body.clubs.find((c: Item) => c.id === club.id);
    // 28 días × 2 turnos, menos el que tapó el bloqueo.
    expect(item.current).toMatchObject({ openSlots: 55, bookedSlots: 3 });
    expect(item.current.occupancy).toBeCloseTo(3 / 55);
    expect(item.previous).toMatchObject({ openSlots: 56, bookedSlots: 1 });
    expect(item.courts).toEqual([expect.objectContaining({ name: 'Cancha 1', openSlots: 55, bookedSlots: 3 })]);
    expect(item.busiestSlots.length).toBeGreaterThan(0);
    expect(item.quietestSlots).toHaveLength(3);
    expect(item.quietestSlots.every((s) => s.occupancy === 0)).toBe(true);
  });

  it('solo pilotos y activos; los que no ofrecieron turnos van al final', async () => {
    const r = await admin('/admin/stats/occupancy?period=this_month');
    expect(r.status).toBe(200);
    const ids: string[] = r.body.clubs.map((c: Item) => c.id);
    expect(ids).not.toContain(lead.id);
    expect(ids.indexOf(club.id)).toBeLessThan(ids.indexOf(empty.id));
    const noSlots = r.body.clubs.find((c: Item) => c.id === empty.id);
    expect(noSlots.current).toMatchObject({ openSlots: 0, bookedSlots: 0, occupancy: 0 });
  });

  it('no manda datos personales de los jugadores', async () => {
    const r = await admin('/admin/stats/occupancy');
    expect(JSON.stringify(r.body)).not.toContain('Lucas');
    expect(JSON.stringify(r.body)).not.toContain('+549');
  });

  it('sin sesión del equipo no entra; un período inválido da error', async () => {
    expect((await http().get('/admin/stats/occupancy')).status).toBe(401);
    expect((await admin('/admin/stats/occupancy?period=siempre')).status).toBe(400);
  });
});
