/** Cobro a los clubes desde el admin, por HTTP: quién entra, validación y el ida y vuelta de un pago. */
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
import { instantToLocalDate } from '@/availability/core/local-time';
import { Club } from '@/clubs/club.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const SLUG = 'test-admin-billing';
const OTHER = 'test-admin-billing-otro';
const mail = (who: string) => `${who}@test-admin-billing.test`;
const PEOPLE = ['boss', 'sales', 'support'];

describe('Admin: cobro a los clubes', () => {
  let app: INestApplication;
  let ds: DataSource;
  let clubId: string;
  const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (who: string) => ({
    get: (path: string) => http().get(path).set('Cookie', cookies[who]),
    post: (path: string, body: object) => http().post(path).set('Cookie', cookies[who]).send(body),
    patch: (path: string, body: object) => http().patch(path).set('Cookie', cookies[who]).send(body),
  });
  const today = () => instantToLocalDate(new Date(), 'America/Argentina/Buenos_Aires');

  const clean = async () => {
    const clubs = await ds.getRepository(Club).findBy({ slug: In([SLUG, OTHER]) });
    if (clubs.length) await ds.getRepository(AdminAudit).delete({ clubId: In(clubs.map((c) => c.id)) });
    await ds.getRepository(Club).delete({ slug: In([SLUG, OTHER]) });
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
      await ds.getRepository(User).save({ email: mail(who), name: who, passwordHash, platformRole });
      cookies[who] = (await adminLogin(http, mail(who), PASSWORD)).cookie;
    }
    const club = await ds
      .getRepository(Club)
      .save({ name: 'Club Test Cobro', slug: SLUG, address: 'Calle 1', city: 'Pueblo', lifecycle: 'pilot' });
    clubId = club.id;
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('soporte no ve ni toca cobros; sin sesión de admin, nada', async () => {
    expect((await as('support').get('/admin/billing')).status).toBe(403);
    expect((await as('support').get(`/admin/clubs/${clubId}/billing`)).status).toBe(403);
    const pay = { amount: 1000, method: 'transfer', paidOn: today() };
    expect((await as('support').post(`/admin/clubs/${clubId}/payments`, pay)).status).toBe(403);
    const trial = { trialEndsOn: today(), reason: 'piloto' };
    expect((await as('support').patch(`/admin/clubs/${clubId}/trial`, trial)).status).toBe(403);
    const voidPath = `/admin/clubs/${clubId}/payments/${randomUUID()}/void`;
    expect((await as('support').post(voidPath, { reason: 'error' })).status).toBe(403);
    expect((await http().get('/admin/billing')).status).toBe(401);
  });

  it('valida lo que se carga', async () => {
    const path = `/admin/clubs/${clubId}/payments`;
    for (const bad of [
      { amount: 10.5, method: 'transfer', paidOn: today() },
      { amount: 0, method: 'transfer', paidOn: today() },
      { amount: 1000, method: 'bitcoin', paidOn: today() },
      { amount: 1000, method: 'transfer', paidOn: '2027-02-30' },
      { amount: 1000, method: 'transfer', paidOn: today(), extra: 1 },
    ]) {
      expect((await as('sales').post(path, bad)).status).toBe(400);
    }
    const trial = `/admin/clubs/${clubId}/trial`;
    expect((await as('sales').patch(trial, { trialEndsOn: '2027-13-01', reason: 'piloto' })).status).toBe(400);
    expect((await as('sales').patch(trial, { trialEndsOn: '2027-01-31' })).status).toBe(400);
    expect((await as('sales').get(`/admin/clubs/${randomUUID()}/billing`)).status).toBe(404);
    const far = await as('sales').patch(trial, { trialEndsOn: '9999-12-31', reason: 'piloto' });
    expect(far.body).toMatchObject({ code: 'TRIAL_OUT_OF_RANGE' });
    const old = await as('sales').post(path, { amount: 1000, method: 'transfer', paidOn: '1900-01-01' });
    expect(old.body).toMatchObject({ code: 'PAID_ON_TOO_OLD' });
  });

  it('no se anula un pago de otro club por la ruta de este', async () => {
    const other = await ds
      .getRepository(Club)
      .save({ name: 'Otro club', slug: OTHER, address: 'Calle 2', city: 'Pueblo', lifecycle: 'pilot' });
    const paid = await as('sales').post(`/admin/clubs/${other.id}/payments`, {
      amount: 1000,
      method: 'cash',
      paidOn: today(),
    });
    const paymentId = paid.body.payments[0].id;
    const res = await as('boss').post(`/admin/clubs/${clubId}/payments/${paymentId}/void`, { reason: 'probando' });
    expect(res.status).toBe(404);
    const still = await as('sales').get(`/admin/clubs/${other.id}/billing`);
    expect(still.body.payments[0]).toMatchObject({ voidedAt: null });
  });

  it('ventas pone la prueba, carga un pago y un superadmin lo anula; todo queda auditado', async () => {
    const trialEndsOn = today();
    const trial = await as('sales').patch(`/admin/clubs/${clubId}/trial`, { trialEndsOn, reason: 'Fin del piloto' });
    expect(trial.status).toBe(200);
    expect(trial.body).toMatchObject({ state: 'trial', trialEndsOn, dueOn: trialEndsOn, daysLeft: 0, payments: [] });

    const paid = await as('sales').post(`/admin/clubs/${clubId}/payments`, {
      amount: 25000,
      method: 'mercadopago',
      paidOn: today(),
      note: '  link de MP  ',
    });
    expect(paid.status).toBe(201);
    // La prueba vence hoy: el mes pago arranca mañana, así que hoy sigue en prueba pero vence un mes después.
    expect(paid.body).toMatchObject({ state: 'trial', daysLeft: expect.any(Number) });
    expect(paid.body.daysLeft).toBeGreaterThanOrEqual(28);
    expect(paid.body.payments).toHaveLength(1);
    const [payment] = paid.body.payments;
    expect(payment).toMatchObject({ amount: 25000, note: 'link de MP', voidedAt: null });

    const list = await as('sales').get('/admin/billing');
    expect(list.body.find((c: { id: string }) => c.id === clubId)).toMatchObject({
      dueOn: paid.body.dueOn,
      name: 'Club Test Cobro',
    });

    const voidPath = `/admin/clubs/${clubId}/payments/${payment.id}/void`;
    expect((await as('boss').post(voidPath, {})).status).toBe(400);
    const voided = await as('boss').post(voidPath, { reason: 'Cargado dos veces' });
    expect(voided.status).toBe(200);
    expect(voided.body).toMatchObject({ state: 'trial', dueOn: trialEndsOn });
    expect(voided.body.payments[0]).toMatchObject({ voidReason: 'Cargado dos veces' });

    const log = await ds.getRepository(AdminAudit).findBy({ clubId });
    expect(log.map((l) => l.action).sort()).toEqual(['payment_registered', 'payment_voided', 'trial_set']);
  });
});
