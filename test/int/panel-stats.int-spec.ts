/**
 * Resumen del club por HTTP: cuenta reservas, plata, origen, faltazos y ocupación con datos reales en Postgres, y no
 * deja ver el resumen de otro club. Crea sus clubes y los borra al terminar.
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
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';
import { User } from '@/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const PASSWORD = 'una-clave-de-prueba';
const SLUGS = ['test-resumen', 'test-resumen-otro'];
const EMAIL = 'staff@test-resumen.test';
const OWNER_EMAIL = 'owner@test-resumen.test';
const OTHER_EMAIL = 'otro@test-resumen.test';
const at = (date: string, hhmm: string) =>
  localToInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);

describe('Panel: resumen del club', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  let cookie = '';
  let ownerCookie = '';
  let staffMemberId = '';
  let ownerMemberId = '';
  let otherMemberId = '';
  const today = instantToLocalDate(new Date(), TZ);
  const yesterday = addLocalDays(today, -1);
  const threeDaysAgo = addLocalDays(today, -3);
  const http = () => request(app.getHttpServer());
  const get = (path: string) => http().get(path).set('Cookie', cookie);

  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: In([EMAIL, OWNER_EMAIL, OTHER_EMAIL]) });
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
    club = await clubs.save({ name: 'Club Resumen', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    // Todos los días 18:00–01:00, turnos de 60: 7 por jornada.
    const court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    await ds.getRepository(PriceRule).save(
      [0, 1, 2, 3, 4, 5, 6].map((d) => ({
        courtId: court.id,
        dayOfWeek: d,
        startMinute: 1080,
        endMinute: 60,
        price: 30000,
      })),
    );
    const customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Lucas Ferreyra', phoneE164: '+5491155550002' });
    const book = (date: string, hhmm: string, extra: Partial<Booking>) =>
      ds.getRepository(Booking).save({
        clubId: club.id,
        courtId: court.id,
        startsAt: at(date, hhmm),
        endsAt: new Date(at(date, hhmm).getTime() + 3_600_000),
        kind: 'booking',
        status: 'confirmed',
        ...(extra.kind === 'block'
          ? { blockReason: 'Lluvia', price: null }
          : { customerId: customer.id, price: 30000 }),
        ...extra,
      } as Partial<Booking>);
    await book(yesterday, '19:00', { source: 'web' });
    await book(yesterday, '20:00', { source: 'manual', status: 'no_show' });
    await book(yesterday, '21:00', { source: 'web', status: 'cancelled' });
    await book(yesterday, '22:00', { source: 'manual', kind: 'block' });
    await book(threeDaysAgo, '19:00', { source: 'recurring', status: 'completed' });

    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const login = async (email: string) => {
      const r = await http().post('/auth/login').send({ email, password: PASSWORD });
      return (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
    };
    const users = ds.getRepository(User);
    const staff = await users.save({ email: EMAIL, name: 'staff', passwordHash });
    const owner = await users.save({ email: OWNER_EMAIL, name: 'dueño', passwordHash });
    const members = ds.getRepository(ClubMember);
    staffMemberId = (await members.save({ clubId: club.id, userId: staff.id, role: 'staff' })).id;
    ownerMemberId = (await members.save({ clubId: club.id, userId: owner.id, role: 'owner' })).id;
    // Un encargado del otro club: el dueño de este no lo puede tocar.
    const stranger = await users.save({ email: OTHER_EMAIL, name: 'otro', passwordHash });
    otherMemberId = (await members.save({ clubId: other.id, userId: stranger.id, role: 'staff' })).id;
    cookie = await login(EMAIL);
    ownerCookie = await login(OWNER_EMAIL);
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('un encargado sin acceso no ve el resumen; el dueño sí', async () => {
    const r = await get(`/clubs/${club.id}/stats`).expect(403);
    expect(r.body.code).toBe('STATS_FORBIDDEN');
    const me = await get('/auth/me').expect(200);
    expect(me.body.clubs).toEqual([expect.objectContaining({ id: club.id, canSeeStats: false })]);
    await http().get(`/clubs/${club.id}/stats`).set('Cookie', ownerCookie).expect(200);
  });

  it('el encargado no se da acceso a sí mismo', async () => {
    await http()
      .patch(`/clubs/${club.id}/members/${staffMemberId}`)
      .set('Cookie', cookie)
      .send({ canSeeStats: true })
      .expect(403);
  });

  it('el dueño le da acceso y desde ahí lo ve', async () => {
    const r = await http()
      .patch(`/clubs/${club.id}/members/${staffMemberId}`)
      .set('Cookie', ownerCookie)
      .send({ canSeeStats: true })
      .expect(200);
    expect(r.body).toMatchObject({ id: staffMemberId, canSeeStats: true });
    const me = await get('/auth/me').expect(200);
    expect(me.body.clubs[0].canSeeStats).toBe(true);
    await get(`/clubs/${club.id}/stats`).expect(200);
  });

  it('el dueño no toca a alguien de otro club, ni a un dueño, ni acepta otra cosa que un sí o no', async () => {
    const patch = (clubId: string, memberId: string, body: object) =>
      http().patch(`/clubs/${clubId}/members/${memberId}`).set('Cookie', ownerCookie).send(body);
    await patch(club.id, otherMemberId, { canSeeStats: true }).expect(404);
    await patch(other.id, otherMemberId, { canSeeStats: true }).expect(404);
    const r = await patch(club.id, ownerMemberId, { canSeeStats: false }).expect(409);
    expect(r.body.code).toBe('NOT_STAFF');
    await patch(club.id, staffMemberId, { canSeeStats: 'true' }).expect(400);
    await patch(club.id, staffMemberId, { canSeeStats: true, role: 'owner' }).expect(400);
  });

  it('últimas 4 semanas: reservas, plata, origen, faltazos y ocupación', async () => {
    const r = await get(`/clubs/${club.id}/stats?period=last_4_weeks`).expect(200);
    expect(r.body).toMatchObject({ period: 'last_4_weeks', timezone: TZ });
    const c = r.body.current;
    expect(c).toMatchObject({ from: addLocalDays(today, -27), to: today });
    expect(c).toMatchObject({
      bookings: 3,
      bySource: { web: 1, manual: 1, recurring: 1 },
      income: 60000,
      lostIncome: 30000,
      noShows: 1,
      // 28 jornadas de 7 turnos, menos el bloqueado. Vendidos: confirmada, faltazo y completada (la cancelada no).
      openSlots: 28 * 7 - 1,
      bookedSlots: 3,
    });
    expect(c.noShowCustomers).toEqual([{ customerId: expect.any(String), name: 'Lucas Ferreyra', count: 1 }]);
    expect(c.courts).toEqual([expect.objectContaining({ name: 'C1', bookedSlots: 3, income: 60000 })]);
    expect(r.body.previous).toMatchObject({ to: addLocalDays(today, -28), bookings: 0 });
  });

  it('sin período usa las últimas 4 semanas', async () => {
    const r = await get(`/clubs/${club.id}/stats`).expect(200);
    expect(r.body.period).toBe('last_4_weeks');
  });

  it('filtra por deporte', async () => {
    const r = await get(`/clubs/${club.id}/stats?sport=padel`).expect(200);
    expect(r.body.current).toMatchObject({ openSlots: 0, bookings: 0, courts: [] });
  });

  it('período inválido: 400', async () => {
    await get(`/clubs/${club.id}/stats?period=year`).expect(400);
  });

  it('el resumen de otro club no se ve', async () => {
    await get(`/clubs/${other.id}/stats`).expect(404);
  });

  it('el dueño le quita el acceso y deja de verlo en el momento', async () => {
    await http()
      .patch(`/clubs/${club.id}/members/${staffMemberId}`)
      .set('Cookie', ownerCookie)
      .send({ canSeeStats: false })
      .expect(200);
    await get(`/clubs/${club.id}/stats`).expect(403);
  });
});
