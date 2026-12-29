/** Lo que se le cobra a cada club: la cuota más alta del mes aunque saque canchas, y el ajuste a mano del equipo. */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AdminAudit } from '@/admin/admin-audit.entity';
import { AppModule } from '@/app.module';
import { addLocalDays, instantToLocalDate } from '@/availability/core/local-time';
import { BillingService } from '@/billing/billing.service';
import { ClubFeeAdjustment } from '@/billing/club-fee-adjustment.entity';
import { ClubFeeHistory } from '@/billing/club-fee-history.entity';
import { ClubPayment } from '@/billing/club-payment.entity';
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { CourtDeletionService } from '@/courts/court-deletion.service';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const SLUG = 'test-club-charge';
const mail = (who: string) => `${who}@test-club-charge.test`;
const PEOPLE = ['boss', 'sales', 'support'];
const today = instantToLocalDate(new Date(), 'America/Argentina/Buenos_Aires');
const tomorrow = addLocalDays(today, 1);

describe('Admin: monto a cobrar', () => {
  let app: INestApplication;
  let ds: DataSource;
  let clubId: string;
  let bossId: string;
  const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const send = (who: string, method: 'get' | 'put' | 'post' | 'patch', path: string, body?: object) =>
    http()[method](`/admin/clubs/${clubId}${path}`).set('Cookie', cookies[who]).send(body);
  const charge = async () => (await send('sales', 'get', '/billing')).body.charge;
  const history = () => ds.getRepository(ClubFeeHistory).find({ where: { clubId }, order: { until: 'ASC' } });
  const court = (price: number, extra: object = {}) => ({
    name: 'Cancha',
    sportCode: 'padel',
    slotMinutes: 60,
    schedule: [{ days: [1], startMinute: 540, endMinute: 1380, price }],
    ...extra,
  });
  const addCourt = async (price: number) => {
    const id = randomUUID();
    expect((await send('boss', 'post', '/courts', { id, ...court(price) })).status).toBe(201);
    return id;
  };
  const editCourt = async (id: string, price: number, extra: object = {}) =>
    expect(
      (
        await send('boss', 'put', `/courts/${id}`, {
          ...court(price, extra),
          active: true,
          reason: 'probando',
          ...extra,
        })
      ).status,
    ).toBe(200);

  const clean = async () => {
    const clubs = await ds.getRepository(Club).findBy({ slug: SLUG });
    if (clubs.length) await ds.getRepository(AdminAudit).delete({ clubId: In(clubs.map((c) => c.id)) });
    await ds.getRepository(Club).delete({ slug: SLUG });
    await ds.getRepository(User).delete({ email: In(PEOPLE.map(mail)) });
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
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const roles = { boss: 'superadmin', sales: 'sales', support: 'support' } as const;
    for (const [who, platformRole] of Object.entries(roles)) {
      const user = await ds.getRepository(User).save({ email: mail(who), name: who, passwordHash, platformRole });
      if (who === 'boss') bossId = user.id;
      cookies[who] = (await adminLogin(http, mail(who), PASSWORD)).cookie;
    }
  });

  beforeEach(async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    clubId = (
      await ds
        .getRepository(Club)
        .save({ name: 'Club Cobro', slug: SLUG, address: '-', city: '-', lifecycle: 'pilot', trialEndsOn: today })
    ).id;
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  /** Dos canchas de $40.000 ($64.000 de cuota) que ya estaban antes de este mes. */
  const twoCourts = async () => {
    const ids = [await addCourt(40000), await addCourt(40000)];
    await ds.getRepository(ClubFeeHistory).delete({ clubId });
    return ids;
  };

  it('borrar una cancha no baja el cobro de este mes; el del siguiente sí', async () => {
    const [, second] = await twoCourts();
    expect(await charge()).toMatchObject({ periodFrom: tomorrow, amount: 64000, peak: null, adjustment: null });

    await app.get(CourtDeletionService).delete(clubId, { userId: bossId, ip: '127.0.0.1' }, second);
    expect(await charge()).toMatchObject({
      amount: 64000,
      calculated: 64000,
      peak: { fee: { monthly: 64000, activeCourts: 2 }, until: expect.any(String) },
    });
    const list = (await http().get('/admin/billing').set('Cookie', cookies.sales)).body;
    expect(list.find((c: { id: string }) => c.id === clubId)).toMatchObject({
      fee: { monthly: 40000 },
      charge: { amount: 64000 },
    });

    // Pagado este mes, el que sigue se calcula sobre el mes que arranca mañana.
    const pay = { amount: 64000, method: 'cash', paidOn: today };
    expect((await send('sales', 'post', '/payments', pay)).status).toBe(201);
    expect(await charge()).toMatchObject({ amount: 40000, peak: null });
  });

  it('desactivar una cancha o bajar el precio tampoco lo baja; cambiar el nombre no anota nada', async () => {
    const [first, second] = await twoCourts();
    await editCourt(first, 40000, { name: 'Central' });
    expect(await history()).toHaveLength(0);

    await editCourt(first, 10000);
    await editCourt(second, 40000, { active: false });
    expect((await history()).map((h) => h.fee.monthly)).toEqual([64000, 46000]);
    expect(await charge()).toMatchObject({ amount: 64000 });
  });

  it('ventas cambia el monto de este mes, y el siguiente vuelve al calculado', async () => {
    await twoCourts();
    const body = { periodFrom: tomorrow, amount: 50000, reason: 'Un cero de más' };
    const adjusted = await send('sales', 'put', '/charge', body);
    expect(adjusted.status).toBe(200);
    const adjustment = { amount: 50000, reason: 'Un cero de más' };
    expect(adjusted.body.charge).toMatchObject({ amount: 50000, calculated: 64000, adjustment });
    // Corregirlo pisa el anterior: hay uno solo por mes.
    expect((await send('sales', 'put', '/charge', { ...body, amount: 55000 })).body.charge.amount).toBe(55000);

    const next = await app
      .get(BillingService)
      .registerPayment(clubId, { amount: 55000, method: 'cash', paidOn: today }, { userId: bossId, ip: '127.0.0.1' });
    expect(await charge()).toMatchObject({ periodFrom: next.periodTo, amount: 64000, adjustment: null });
    // Con la pantalla vieja ya no se puede tocar un mes pagado.
    expect((await send('sales', 'put', '/charge', body)).body).toMatchObject({ code: 'CHARGE_PERIOD_CHANGED' });
  });

  it('se puede volver al calculado, y todo queda auditado', async () => {
    await twoCourts();
    const reset = { periodFrom: tomorrow, reason: 'Era correcto' };
    expect((await send('sales', 'post', '/charge/reset', reset)).body).toMatchObject({ code: 'CHARGE_NOT_ADJUSTED' });
    await send('sales', 'put', '/charge', { periodFrom: tomorrow, amount: 50000, reason: 'Un cero de más' });
    const back = await send('sales', 'post', '/charge/reset', reset);
    expect(back.status).toBe(200);
    expect(back.body.charge).toMatchObject({ amount: 64000, adjustment: null });

    const log = await ds.getRepository(AdminAudit).find({ where: { clubId }, order: { createdAt: 'ASC' } });
    expect(log.filter((l) => l.action.startsWith('fee_'))).toMatchObject([
      { action: 'fee_adjusted', reason: 'Un cero de más', detail: { before: 64000, after: 50000 } },
      { action: 'fee_adjustment_removed', reason: 'Era correcto', detail: { before: 50000, after: 64000 } },
    ]);
  });

  it('un club sin prueba ni pagos también se puede ajustar, y uno solo a la vez', async () => {
    await ds.getRepository(Club).update({ id: clubId }, { trialEndsOn: null });
    await twoCourts();
    expect(await charge()).toMatchObject({ periodFrom: null, amount: 64000 });
    const body = { periodFrom: null, amount: 50000, reason: 'Acuerdo' };
    await send('sales', 'put', '/charge', body);
    expect((await send('sales', 'put', '/charge', { ...body, amount: 45000 })).body.charge.amount).toBe(45000);
    const back = await send('sales', 'post', '/charge/reset', { periodFrom: null, reason: 'Listo' });
    expect(back.body.charge).toMatchObject({ amount: 64000, adjustment: null });
  });

  it('el ajuste sin fecha sigue al primer pago si se anula, y se termina al cargar una prueba', async () => {
    await ds.getRepository(Club).update({ id: clubId }, { trialEndsOn: null });
    await twoCourts();
    await send('sales', 'put', '/charge', { periodFrom: null, amount: 50000, reason: 'Acuerdo' });
    const paid = await send('sales', 'post', '/payments', { amount: 5000, method: 'cash', paidOn: today });
    const { id } = paid.body.payments[0];
    expect((await send('sales', 'post', `/payments/${id}/void`, { reason: 'Monto mal' })).status).toBe(200);
    expect(await charge()).toMatchObject({ periodFrom: today, amount: 50000 });

    await ds.getRepository(ClubPayment).delete({ clubId });
    await ds.getRepository(ClubFeeAdjustment).update({ clubId }, { periodFrom: null });
    const billing = app.get(BillingService);
    const actor = { userId: bossId, ip: '127.0.0.1' };
    await billing.setTrial(clubId, today, 'Prueba', actor);
    await billing.setTrial(clubId, null, 'Sin prueba', actor);
    expect(await charge()).toMatchObject({ periodFrom: null, amount: 64000, adjustment: null });
  });

  it('dos cambios a la vez no pierden la cuota alta', async () => {
    const deletion = app.get(CourtDeletionService);
    for (let i = 0; i < 5; i++) {
      await ds.query('DELETE FROM courts WHERE club_id = $1', [clubId]);
      const [first, second] = await twoCourts();
      await Promise.all([deletion.delete(clubId, { userId: bossId, ip: '127.0.0.1' }, second), editCourt(first, 2000)]);
      const log = await history();
      expect(log[0].fee.monthly).toBe(64000);
      expect(await charge()).toMatchObject({ amount: 64000 });
    }
  });

  it('soporte no puede, y valida lo que se carga', async () => {
    const ok = { periodFrom: tomorrow, amount: 50000, reason: 'Un cero de más' };
    expect((await send('support', 'put', '/charge', ok)).status).toBe(403);
    expect((await send('support', 'post', '/charge/reset', ok)).status).toBe(403);
    for (const bad of [
      { ...ok, reason: undefined },
      { ...ok, amount: 0 },
      { ...ok, amount: 10.5 },
      { ...ok, periodFrom: undefined },
      { ...ok, periodFrom: '2027-02-30' },
    ]) {
      expect((await send('sales', 'put', '/charge', bad)).status).toBe(400);
    }
  });
});
