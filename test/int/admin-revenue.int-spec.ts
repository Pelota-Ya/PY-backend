/**
 * Plata que pasa por Pelota Ya: lo que cobró cada club por sus turnos jugados, mes a mes. Solo superadmin y ventas.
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
import { Booking, type BookingSource, type BookingStatus } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { lastMonths, type MonthRevenue } from '@/stats/core/months';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const EMAILS = ['ventas@test-plata.test', 'soporte@test-plata.test'];
const SLUGS = ['test-plata', 'test-plata-contacto'];
const TZ = 'America/Argentina/Buenos_Aires';

interface Item {
  id: string;
  months: MonthRevenue[];
  planShare: number | null;
}

describe('Plata que pasa por Pelota Ya', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let lead: Club;
  let sales = '';
  let support = '';
  let months: string[] = [];
  let hour = 0;

  const http = () => request(app.getHttpServer());
  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: In(EMAILS) });
  };

  /** Un turno de una hora el día local `day` (cada uno a otra hora, para no pisarse). */
  async function book(
    target: Club,
    day: string,
    price: number | null,
    status: BookingStatus = 'completed',
    source: BookingSource = 'web',
    extra: Partial<Booking> = {},
  ) {
    const court = await ds.getRepository(Court).findOneByOrFail({ clubId: target.id });
    const customer = await ds.getRepository(Customer).findOneByOrFail({ clubId: target.id });
    const startsAt = localToInstant(day, 8 * 60 + 60 * (hour++ % 14), TZ);
    await ds.getRepository(Booking).save({
      clubId: target.id,
      courtId: court.id,
      customerId: customer.id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 3_600_000),
      kind: 'booking',
      status,
      source,
      price,
      ...extra,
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
    club = await clubs.save({ ...base, name: 'Club Plata', slug: SLUGS[0], lifecycle: 'active' });
    lead = await clubs.save({ ...base, name: 'Club Contacto', slug: SLUGS[1], lifecycle: 'lead' });
    for (const c of [club, lead]) {
      const { id: courtId } = await ds
        .getRepository(Court)
        .save({ clubId: c.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
      await ds
        .getRepository(PriceRule)
        .save({ courtId, dayOfWeek: 1, startMinute: 18 * 60, endMinute: 23 * 60, price: 30000 });
      await ds.getRepository(Customer).save({ clubId: c.id, name: 'Lucas Ferreyra', phoneE164: '+5491155550004' });
    }
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    await ds.getRepository(User).save([
      { email: EMAILS[0], name: 'Ventas', passwordHash, platformRole: 'sales' },
      { email: EMAILS[1], name: 'Soporte', passwordHash, platformRole: 'support' },
    ]);
    sales = (await adminLogin(http, EMAILS[0], PASSWORD)).cookie;
    support = (await adminLogin(http, EMAILS[1], PASSWORD)).cookie;

    const today = instantToLocalDate(new Date(), TZ);
    months = lastMonths(today);
    // El 10 del mes pasado: un día seguro dentro del mes, ya jugado.
    const lastMonth = `${months[4]}-10`;
    const court = await ds.getRepository(Court).findOneByOrFail({ clubId: club.id });
    const customer = await ds.getRepository(Customer).findOneByOrFail({ clubId: club.id });
    const fixed = await ds.getRepository(RecurringBooking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: customer.id,
      dayOfWeek: 2,
      startMinute: 21 * 60,
      durationMinutes: 60,
      startsOn: `${months[0]}-01`,
    });
    // Mes pasado: 30.000 web + 20.000 a mano + 25.000 de un turno fijo que entró por la web (pedido aprobado).
    await book(club, lastMonth, 30000);
    await book(club, lastMonth, 20000, 'completed', 'manual');
    await book(club, lastMonth, 25000, 'completed', 'web', { recurringBookingId: fixed.id, occurrenceDate: lastMonth });
    // Uno a mano sin precio: cuenta como turno, no como plata.
    await book(club, lastMonth, null, 'completed', 'manual');
    // No suman: faltazo, cancelado, pendiente y bloqueo.
    await book(club, lastMonth, 99000, 'no_show');
    await book(club, lastMonth, 99000, 'cancelled');
    await book(club, lastMonth, 99000, 'pending_approval');
    await book(club, lastMonth, 99000, 'confirmed', 'manual', { kind: 'block', customerId: null });
    // Hace 7 meses: fuera de la ventana.
    await book(club, `${addLocalDays(`${months[0]}-01`, -20).slice(0, 7)}-10`, 99000);
    // Un turno confirmado de la semana que viene: todavía no se jugó.
    await book(club, addLocalDays(today, 7), 99000, 'confirmed');
    await book(lead, lastMonth, 50000);
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('por club y por mes: turnos jugados con precio, la parte web y los que no tienen precio', async () => {
    const r = await http().get('/admin/billing/revenue').set('Cookie', sales);
    expect(r.status).toBe(200);
    expect(r.body.months).toEqual(months);
    const item: Item = r.body.clubs.find((c: Item) => c.id === club.id);
    expect(item.months).toHaveLength(6);
    expect(item.months[4]).toEqual({ month: months[4], income: 75000, webIncome: 30000, bookings: 4, unpriced: 1 });
    expect(item.months.filter((m, i) => i !== 4).every((m) => m.income === 0 && m.bookings === 0)).toBe(true);
    // La cuota de una sola cancha es su turno más caro: 30.000 sobre 75.000.
    expect(item.planShare).toBe(0.4);
  });

  it('solo pilotos y activos, y el total suma los clubes', async () => {
    const r = await http().get('/admin/billing/revenue').set('Cookie', sales);
    const ids: string[] = r.body.clubs.map((c: Item) => c.id);
    expect(ids).not.toContain(lead.id);
    const sum = r.body.clubs.reduce((acc: number, c: Item) => acc + c.months[4].income, 0);
    expect(r.body.total[4].income).toBe(sum);
  });

  it('no manda datos de los jugadores', async () => {
    const body = JSON.stringify((await http().get('/admin/billing/revenue').set('Cookie', sales)).body);
    expect(body).not.toContain('Lucas');
    expect(body).not.toContain('+549');
  });

  it('soporte no ve plata; sin sesión no entra', async () => {
    expect((await http().get('/admin/billing/revenue').set('Cookie', support)).status).toBe(403);
    expect((await http().get('/admin/billing/revenue')).status).toBe(401);
  });
});
