/**
 * Turnos perdidos por aprobación en el admin: aprobadas, vencidas, tiempo de respuesta y pendientes, por club.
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
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const EMAIL = 'soporte@test-aprobacion.test';
const SLUGS = ['test-aprobacion', 'test-aprobacion-bien', 'test-aprobacion-contacto'];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Item {
  id: string;
  approved: number;
  expired: number;
  expiredShare: number;
  lostIncome: number;
  medianMinutesToApprove: number | null;
  pending: number;
  nextDeadline: string | null;
  needsAttention: boolean;
}

describe('Turnos perdidos por aprobación en el admin', () => {
  let app: INestApplication;
  let ds: DataSource;
  let slow: Club;
  let good: Club;
  let lead: Club;
  let cookie = '';
  const now = Date.now();
  /** Turno pendiente más próximo del club lento: vence 2 h antes. */
  const nextPending = new Date(now + 5 * HOUR);

  const http = () => request(app.getHttpServer());
  const admin = (path: string) => http().get(path).set('Cookie', cookie);
  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: EMAIL });
  };

  /** Un turno de una hora con fecha de creación y de resolución propias (cada uno en su hora: no se pisan). */
  let offset = 0;
  async function book(club: Club, over: Partial<Booking> & { createdAt?: Date }) {
    const court = await ds.getRepository(Court).findOneByOrFail({ clubId: club.id });
    const customer = await ds.getRepository(Customer).findOneByOrFail({ clubId: club.id });
    const startsAt = over.startsAt ?? new Date(now - 40 * DAY + offset++ * HOUR);
    const saved = await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: customer.id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + HOUR),
      kind: 'booking',
      source: 'web',
      price: 30000,
      status: 'completed',
      ...over,
    });
    // createdAt lo pone la base al insertar: se corrige después para medir el tiempo de respuesta.
    if (over.createdAt) await ds.getRepository(Booking).update(saved.id, { createdAt: over.createdAt });
  }

  const approvedAfter = (club: Club, minutes: number, daysAgo = 3) => {
    const createdAt = new Date(now - daysAgo * DAY);
    return book(club, { createdAt, approvedAt: new Date(createdAt.getTime() + minutes * 60_000) });
  };
  const expired = (club: Club, daysAgo = 2) =>
    book(club, {
      status: 'cancelled',
      cancelledBy: 'system',
      cancelReason: 'approval_expired',
      cancelledAt: new Date(now - daysAgo * DAY),
    });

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
    const base = { address: '-', city: '-' };
    slow = await clubs.save({ ...base, name: 'Club Lento', slug: SLUGS[0], lifecycle: 'pilot' });
    good = await clubs.save({ ...base, name: 'Club Atento', slug: SLUGS[1], lifecycle: 'active' });
    lead = await clubs.save({ ...base, name: 'Club Contacto', slug: SLUGS[2], lifecycle: 'lead' });
    for (const c of [slow, good, lead]) {
      await ds.getRepository(Court).save({ clubId: c.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
      await ds.getRepository(Customer).save({ clubId: c.id, name: 'Lucas Ferreyra', phoneE164: '+5491155550004' });
    }
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    await ds.getRepository(User).save({ email: EMAIL, name: 'Soporte', passwordHash, platformRole: 'support' });
    cookie = (await adminLogin(http, EMAIL, PASSWORD)).cookie;

    // Club lento: 3 aprobadas (30, 90 y 600 min → mediana 90), 2 vencidas y 2 pendientes ahora.
    await approvedAfter(slow, 30);
    await approvedAfter(slow, 90);
    await approvedAfter(slow, 600);
    await expired(slow);
    await expired(slow, 10);
    await book(slow, { status: 'pending_approval', startsAt: nextPending });
    await book(slow, { status: 'pending_approval', startsAt: new Date(now + 30 * HOUR) });
    // No cuentan: vencida y aprobada de hace más de 30 días; una cancelada por el club; un turno común.
    await expired(slow, 45);
    await approvedAfter(slow, 15, 45);
    await book(slow, { status: 'cancelled', cancelledBy: 'club', cancelledAt: new Date(now - DAY) });
    await book(slow, {});
    // Club atento: 4 aprobadas rápido, ninguna vencida.
    for (let i = 0; i < 4; i++) await approvedAfter(good, 10);
    // Contacto: no se mide aunque tenga vencidas.
    await expired(lead);
    await expired(lead);
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('por club: aprobadas y vencidas de 30 días, tiempo de respuesta y pendientes de ahora', async () => {
    const r = await admin('/admin/stats/approvals');
    expect(r.status).toBe(200);
    expect(r.body.days).toBe(30);
    const item: Item = r.body.clubs.find((c: Item) => c.id === slow.id);
    expect(item).toMatchObject({
      approved: 3,
      expired: 2,
      expiredShare: 0.4,
      lostIncome: 60000,
      medianMinutesToApprove: 90,
      pending: 2,
      nextDeadline: new Date(nextPending.getTime() - 2 * HOUR).toISOString(),
      needsAttention: true,
    });
    expect(r.body.clubs.find((c: Item) => c.id === good.id)).toMatchObject({
      approved: 4,
      expired: 0,
      medianMinutesToApprove: 10,
      pending: 0,
      nextDeadline: null,
      needsAttention: false,
    });
  });

  it('solo pilotos y activos, y primero los que hay que llamar', async () => {
    const ids: string[] = (await admin('/admin/stats/approvals')).body.clubs.map((c: Item) => c.id);
    expect(ids).not.toContain(lead.id);
    expect(ids.indexOf(slow.id)).toBeLessThan(ids.indexOf(good.id));
  });

  it('no manda datos personales de los jugadores', async () => {
    const body = JSON.stringify((await admin('/admin/stats/approvals')).body);
    expect(body).not.toContain('Lucas');
    expect(body).not.toContain('+549');
  });

  it('sin sesión del equipo no entra', async () => {
    expect((await http().get('/admin/stats/approvals')).status).toBe(401);
  });
});
