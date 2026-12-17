/**
 * Cobro a los clubes: prueba gratis y pagos cargados por el equipo. Contra Postgres real: el lock del club es el que
 * evita que dos pagos cargados a la vez tomen el mismo mes, y cada cambio queda en la auditoría.
 */
import 'dotenv/config';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AdminAudit } from '@/admin/admin-audit.entity';
import { AppModule } from '@/app.module';
import { BillingService } from '@/billing/billing.service';
import { Club } from '@/clubs/club.entity';
import { User } from '@/users/user.entity';

const SLUG = 'test-int-billing';
const EMAIL = 'equipo@test-int-billing.test';
// "Ahora" fijo: 20/01/2027 12:00 en Buenos Aires.
const NOW = new Date('2027-01-20T12:00:00-03:00');

describe('Cobro a los clubes', () => {
  let app: INestApplication;
  let ds: DataSource;
  let billing: BillingService;
  let club: Club;
  let actor: { userId: string; ip: string };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = await mod.createNestApplication().init();
    ds = app.get(DataSource);
    billing = app.get(BillingService);
    await ds.getRepository(Club).delete({ slug: SLUG });
    await ds.getRepository(User).delete({ email: EMAIL });
    const user = await ds.getRepository(User).save({ email: EMAIL, name: 'Equipo', passwordHash: null });
    actor = { userId: user.id, ip: '127.0.0.1' };
  });

  beforeEach(async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    club = await ds
      .getRepository(Club)
      .save({ name: 'Club Cobro', slug: SLUG, address: '-', city: '-', lifecycle: 'pilot' });
  });

  afterAll(async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    await ds.getRepository(User).delete({ email: EMAIL });
    await app.close();
  });

  const pay = (paidOn = '2027-01-20') =>
    billing.registerPayment(club.id, { amount: 30000, method: 'transfer', paidOn }, actor, NOW);

  it('un club sin prueba ni pagos no tiene vencimiento', async () => {
    expect(await billing.status(club.id, NOW)).toMatchObject({ state: 'none', dueOn: null });
  });

  it('cargar la prueba gratis la deja auditada con el valor anterior', async () => {
    await billing.setTrial(club.id, '2027-01-15', 'Piloto de un mes', actor);
    expect(await billing.status(club.id, NOW)).toMatchObject({ state: 'overdue', dueOn: '2027-01-15', daysLeft: -5 });
    const entry = await ds.getRepository(AdminAudit).findOneByOrFail({ clubId: club.id, action: 'trial_set' });
    expect(entry).toMatchObject({ reason: 'Piloto de un mes', detail: { before: null, after: '2027-01-15' } });
  });

  it('un pago tarde arranca en el vencimiento y deja al club al día', async () => {
    await billing.setTrial(club.id, '2027-01-15', 'Piloto', actor);
    const payment = await pay();
    expect(payment).toMatchObject({ periodFrom: '2027-01-16', periodTo: '2027-02-16', createdByUserId: actor.userId });
    expect(await billing.status(club.id, NOW)).toMatchObject({ state: 'active', dueOn: '2027-02-15' });
  });

  it('dos pagos cargados a la vez cubren dos meses distintos', async () => {
    await billing.setTrial(club.id, '2027-01-15', 'Piloto', actor);
    const periods = (await Promise.all([pay(), pay()])).map((p) => p.periodFrom).sort();
    expect(periods).toEqual(['2027-01-16', '2027-02-16']);
  });

  it('no acepta un pago con fecha posterior a hoy', async () => {
    await expect(pay('2027-01-21')).rejects.toMatchObject({ response: { code: 'PAID_ON_FUTURE' } });
  });

  it('anular un pago lo saca del vencimiento, queda guardado y no se puede anular dos veces', async () => {
    await billing.setTrial(club.id, '2027-01-15', 'Piloto', actor);
    const payment = await pay();
    await billing.voidPayment(club.id, payment.id, 'Lo cargué dos veces', actor, NOW);
    expect(await billing.status(club.id, NOW)).toMatchObject({ state: 'overdue', dueOn: '2027-01-15' });
    expect((await billing.payments(club.id))[0]).toMatchObject({ id: payment.id, voidReason: 'Lo cargué dos veces' });
    await expect(billing.voidPayment(club.id, payment.id, 'Otra vez', actor, NOW)).rejects.toMatchObject({
      response: { code: 'PAYMENT_ALREADY_VOIDED' },
    });
  });

  it('no anula un pago de otro club', async () => {
    const payment = await pay();
    const other = await ds.getRepository(Club).save({ name: 'Otro', slug: `${SLUG}-otro`, address: '-', city: '-' });
    try {
      await expect(billing.voidPayment(other.id, payment.id, 'x', actor, NOW)).rejects.toMatchObject({ status: 404 });
    } finally {
      await ds.getRepository(Club).delete({ id: other.id });
    }
  });
});
