/**
 * Campana del panel: qué se notifica, una sola por reserva, y lo visto / quitado / eliminado de cada persona.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { type DeepPartial, DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';
import { MAX_NOTIFICATIONS, NotificationsService } from '@/notifications/notifications.service';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { RecurringConflict } from '@/recurring-bookings/recurring-conflict.entity';
import { User } from '@/users/user.entity';

const PASSWORD = 'una-clave-de-prueba';
const mail = (who: string) => `${who}@test-notifications.test`;
const SLUGS = ['test-notifications', 'test-notifications-otro'];
const WHO = ['owner', 'staff', 'otro'];
const HOUR = 3600_000;

describe('Campana de notificaciones', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  let court: Court;
  let otherCourt: Court;
  let customer: Customer;
  const cookies: Record<string, string> = {};
  let slot = 0;

  const http = () => request(app.getHttpServer());
  const url = (c: Club = club) => `/clubs/${c.id}/notifications`;
  const bell = async (who = 'owner') => (await http().get(url()).set('Cookie', cookies[who]).expect(200)).body;
  const post = (action: string, body: object, who = 'owner') =>
    http().post(`${url()}/${action}`).set('Cookie', cookies[who]).send(body);
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

  /** Reserva en un horario propio (no se pisan), con la fecha de creación pedida. */
  const book = async (createdAt: Date, data: DeepPartial<Booking> = {}) => {
    const startsAt = new Date(Date.now() + (24 + slot++) * HOUR);
    const b = await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      startsAt,
      endsAt: new Date(startsAt.getTime() + HOUR),
      source: 'web',
      customerId: customer.id,
      submittedName: 'Juan Pérez',
      ...data,
    } as Booking);
    await ds.query(`UPDATE bookings SET created_at = $2 WHERE id = $1`, [b.id, createdAt]);
    return b;
  };
  const cancelled = (by: 'customer' | 'club' | 'system', at: Date): DeepPartial<Booking> => ({
    status: 'cancelled',
    cancelledBy: by,
    cancelledAt: at,
    cancelReason: by === 'system' ? 'approval_expired' : null,
  });

  const clean = async () => {
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: In(WHO.map(mail)) });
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
    club = await clubs.save({ name: 'Club Campana', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    const courts = ds.getRepository(Court);
    court = await courts.save({ clubId: club.id, name: 'Cancha 1', sportCode: 'futbol5', slotMinutes: 60 });
    otherCourt = await courts.save({ clubId: other.id, name: 'Ajena', sportCode: 'futbol5', slotMinutes: 60 });
    customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Ana Gómez', phoneE164: '+5491161009999' } as Customer);
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const who of WHO) {
      const user = await ds.getRepository(User).save({ email: mail(who), name: who, passwordHash });
      await ds.getRepository(ClubMember).save({
        clubId: who === 'otro' ? other.id : club.id,
        userId: user.id,
        role: who === 'staff' ? 'staff' : 'owner',
      });
      const r = await http()
        .post('/auth/login')
        .send({ email: mail(who), password: PASSWORD });
      cookies[who] = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
    }
  });

  beforeEach(async () => {
    slot = 0;
    await ds.getRepository(Booking).delete({ clubId: In([club.id, other.id]) });
    await ds.getRepository(RecurringBooking).delete({ clubId: club.id });
    await ds.query(
      `DELETE FROM notification_dismissals WHERE member_id IN (SELECT id FROM club_members WHERE club_id = $1)`,
      [club.id],
    );
    await ds
      .getRepository(ClubMember)
      .update({ clubId: club.id }, { notificationsSeenAt: ago(5), notificationsClearedAt: null });
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('muestra cada tipo: primero lo que hay que resolver y después las novedades, de la más nueva a la más vieja', async () => {
    await book(ago(4));
    await book(ago(9), cancelled('customer', ago(1)));
    await book(ago(9), cancelled('system', ago(2)));
    await book(ago(6), { recurringRequest: 'pending' });
    await book(ago(3), { status: 'pending_approval', recurringRequest: 'pending' });
    const rule = await ds.getRepository(RecurringBooking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: customer.id,
      dayOfWeek: 2,
      startMinute: 1260,
      durationMinutes: 60,
      startsOn: '2026-01-01',
    } as RecurringBooking);
    await ds
      .getRepository(RecurringConflict)
      .save({ clubId: club.id, recurringBookingId: rule.id, startsAt: new Date(Date.now() + 48 * HOUR) });

    const { items, unread } = await bell();
    expect(items.map((i: { type: string }) => i.type)).toEqual([
      'pending_approval',
      'recurring_conflict',
      'recurring_request',
      'customer_cancelled',
      'approval_expired',
      'new_booking',
    ]);
    expect(items[0]).toMatchObject({ customerName: 'Juan Pérez', courtName: 'Cancha 1', unread: true });
    expect(items[1].customerName).toBe('Ana Gómez');
    // El pedido entró antes de la última vez que abrió la campana.
    expect(items[2].unread).toBe(false);
    expect(unread).toBe(5);
  });

  it('no notifica lo que hace el club, lo de otro club ni lo de hace más de 7 días', async () => {
    await book(ago(1), { source: 'manual' });
    await book(ago(1), { source: 'manual', kind: 'block', customerId: null, submittedName: null });
    await book(ago(2), cancelled('club', ago(1)));
    await book(ago(24 * 8));
    const foreign = await ds
      .getRepository(Customer)
      .save({ clubId: other.id, name: 'Ajeno', phoneE164: '+5491161009998' } as Customer);
    await book(ago(1), { clubId: other.id, courtId: otherCourt.id, customerId: foreign.id });
    expect(await bell()).toEqual({ unread: 0, items: [] });
    await http().get(url()).set('Cookie', cookies.otro).expect(404);
  });

  it('muestra 50 como mucho y lo que hay que resolver no queda afuera', async () => {
    const pending = await book(ago(100), { status: 'pending_approval' });
    for (let i = 0; i < MAX_NOTIFICATIONS; i++) await book(ago(1));
    const { items } = await bell();
    expect(items).toHaveLength(MAX_NOTIFICATIONS);
    expect(items[0].key).toBe(`${pending.id}:created`);
  });

  it('lo que hay que resolver sigue hasta que se resuelve: sin los 7 días y sin quitar ni eliminar', async () => {
    const pending = await book(ago(24 * 9), { status: 'pending_approval' });
    const rule = await ds.getRepository(RecurringBooking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: customer.id,
      dayOfWeek: 2,
      startMinute: 1260,
      durationMinutes: 60,
      startsOn: '2026-01-01',
    } as RecurringBooking);
    const conflict = await ds
      .getRepository(RecurringConflict)
      .save({ clubId: club.id, recurringBookingId: rule.id, startsAt: new Date(Date.now() + 21 * 24 * HOUR) });
    await ds.query(`UPDATE recurring_conflicts SET created_at = $2 WHERE id = $1`, [conflict.id, ago(24 * 10)]);
    const news = await book(ago(1));
    const keys = async () => (await bell()).items.map((i: { key: string }) => i.key);
    const toSolve = [`${pending.id}:created`, `${conflict.id}:conflict`];
    expect(await keys()).toEqual([...toSolve, `${news.id}:created`]);

    for (const key of toSolve) await post('dismiss', { key }).expect(204);
    await post('clear', { until: new Date().toISOString() }).expect(204);
    expect(await keys()).toEqual(toSolve);

    await ds.getRepository(Booking).update({ id: pending.id }, { status: 'confirmed' });
    await ds.getRepository(RecurringConflict).update({ id: conflict.id }, { resolved: true });
    expect(await keys()).toEqual([]);
  });

  it('al verlas dejan de contar (aunque Postgres guarde microsegundos), quedan en la lista y no afectan a otra persona', async () => {
    const b = await book(ago(1));
    await ds.query(
      `UPDATE bookings SET created_at = date_trunc('milliseconds', created_at) + interval '7 microseconds' WHERE id = $1`,
      [b.id],
    );
    const before = await bell();
    expect(before.unread).toBe(1);

    // Entra otra mientras tiene la campana abierta: esa sigue siendo nueva.
    await book(ago(0.5));
    await post('seen', { until: before.items[0].at }).expect(204);
    const after = await bell();
    expect(after.items.map((i: { unread: boolean }) => i.unread)).toEqual([true, false]);
    expect((await bell('staff')).unread).toBe(2);
  });

  it('"vista" no retrocede ni pasa de ahora', async () => {
    await post('seen', { until: new Date(Date.now() + 1000 * HOUR).toISOString() }).expect(204);
    await post('seen', { until: ago(50).toISOString() }).expect(204);
    const m = await ds.getRepository(ClubMember).findOneByOrFail({ clubId: club.id, role: 'owner' });
    expect(Math.abs(Date.now() - m.notificationsSeenAt.getTime())).toBeLessThan(60_000);
  });

  it('quitar una no la trae de vuelta, pero si después el jugador cancela eso sí se avisa', async () => {
    const b = await book(ago(1));
    await book(ago(2));
    await post('dismiss', { key: `${b.id}:created` }).expect(204);
    await post('dismiss', { key: `${b.id}:created` }).expect(204);
    expect((await bell()).items).toHaveLength(1);
    expect((await bell('staff')).items).toHaveLength(2);

    await ds.getRepository(Booking).update({ id: b.id }, cancelled('customer', new Date()));
    expect((await bell()).items[0]).toMatchObject({ key: `${b.id}:cancelled`, unread: true });
  });

  it('"Eliminar todas" vacía la lista y lo que entra después aparece', async () => {
    const b = await book(ago(1));
    await ds.query(
      `UPDATE bookings SET created_at = date_trunc('milliseconds', created_at) + interval '7 microseconds' WHERE id = $1`,
      [b.id],
    );
    await post('clear', { until: (await bell()).items[0].at }).expect(204);
    expect((await bell()).items).toEqual([]);
    expect((await bell('staff')).items).toHaveLength(1);
    const later = await book(ago(0.1));
    expect((await bell()).items.map((i: { key: string }) => i.key)).toEqual([`${later.id}:created`]);
  });

  it('rechaza claves y fechas inválidas, y a quien no es del club', async () => {
    for (const key of ['x', '1:created', `${court.id}:otra`]) await post('dismiss', { key }).expect(400);
    for (const until of ['ayer', '-100000-01-01T00:00:00Z', null]) await post('seen', { until }).expect(400);
    await post('clear', {}).expect(400);
    for (const action of ['seen', 'clear']) await post(action, { until: ago(0).toISOString() }, 'otro').expect(404);
    await post('dismiss', { key: `${court.id}:created` }, 'otro').expect(404);
  });

  it('olvida lo quitado hace más de 7 días', async () => {
    const m = await ds.getRepository(ClubMember).findOneByOrFail({ clubId: club.id, role: 'owner' });
    const service = app.get(NotificationsService);
    const count = async () =>
      (await ds.query(`SELECT count(*)::int AS n FROM notification_dismissals WHERE member_id = $1`, [m.id]))[0].n;
    const b = await book(ago(1));
    await service.dismiss(m, `${b.id}:created`);
    expect(await count()).toBe(1);
    await service.dismiss(m, `${b.id}:created`, new Date(Date.now() + 8 * 24 * HOUR));
    expect(await count()).toBe(0);
  });

  it('no guarda lo quitado si no es de este club', async () => {
    const foreign = await ds
      .getRepository(Customer)
      .save({ clubId: other.id, name: 'Ajeno', phoneE164: '+5491161009997' } as Customer);
    const b = await book(ago(1), { clubId: other.id, courtId: otherCourt.id, customerId: foreign.id });
    for (const id of [b.id, court.id]) await post('dismiss', { key: `${id}:created` }).expect(204);
    const rows = await ds.query(
      `SELECT d.key FROM notification_dismissals d JOIN club_members m ON m.id = d.member_id WHERE m.club_id = $1`,
      [club.id],
    );
    expect(rows).toEqual([]);
  });
});
