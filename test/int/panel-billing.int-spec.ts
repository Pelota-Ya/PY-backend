/** "Mi plan" del panel por HTTP: solo el dueño de ese club, y sin lo interno del equipo. */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In, Like } from 'typeorm';
import { AdminAudit } from '@/admin/admin-audit.entity';
import { AppModule } from '@/app.module';
import { instantToLocalDate } from '@/availability/core/local-time';
import { BillingService } from '@/billing/billing.service';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { User } from '@/users/user.entity';

// env() se lee recién al levantar la app (beforeAll): esto le gana al .env.
Object.assign(process.env, {
  BILLING_PRICE: '25000',
  BILLING_ALIAS: 'pelotaya.cobros',
  BILLING_CBU: '0000003100000000000001',
  BILLING_HOLDER: 'Pelota Ya',
  BILLING_MP_LINK: 'https://mpago.la/prueba',
  BILLING_WHATSAPP: '5492923000000',
});

const PASSWORD = 'una-clave-de-prueba';
const DOMAIN = '@test-panel-billing.test';
const mail = (who: string) => `${who}${DOMAIN}`;
const SLUGS = ['test-panel-billing', 'test-panel-billing-otro'];

describe('Panel: Mi plan', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let other: Club;
  const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const plan = (who: string, c: Club = club) => http().get(`/clubs/${c.id}/billing`).set('Cookie', cookies[who]);

  const clean = async () => {
    const clubs = await ds.getRepository(Club).findBy({ slug: In(SLUGS) });
    if (clubs.length) await ds.getRepository(AdminAudit).delete({ clubId: In(clubs.map((c) => c.id)) });
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.getRepository(User).delete({ email: Like(`%${DOMAIN}`) });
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
    club = await clubs.save({ name: 'Club Plan', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    other = await clubs.save({ name: 'Otro Club', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    for (const [who, c, role] of [
      ['owner', club, 'owner'],
      ['staff', club, 'staff'],
      ['otro-owner', other, 'owner'],
    ] as const) {
      const user = await ds.getRepository(User).save({ email: mail(who), name: 'Persona', passwordHash });
      await ds.getRepository(ClubMember).save({ clubId: c.id, userId: user.id, role });
      const r = await http()
        .post('/auth/login')
        .send({ email: mail(who), password: PASSWORD });
      cookies[who] = (r.headers['set-cookie']?.[0] ?? '').split(';')[0];
    }
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('el dueño ve su plan, cómo pagar y sus pagos, sin notas ni pagos anulados', async () => {
    const billing = app.get(BillingService);
    const actor = { userId: (await ds.getRepository(User).findOneByOrFail({ email: mail('owner') })).id, ip: '::1' };
    const today = instantToLocalDate(new Date(), club.timezone);
    await billing.setTrial(club.id, today, 'Fin del piloto', actor);
    const kept = await billing.registerPayment(
      club.id,
      { amount: 25000, method: 'transfer', paidOn: today, note: 'interna' },
      actor,
    );
    const voided = await billing.registerPayment(club.id, { amount: 25000, method: 'cash', paidOn: today }, actor);
    await billing.voidPayment(club.id, voided.id, 'Cargado dos veces', actor);

    const r = await plan('owner');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      state: 'trial',
      trialEndsOn: today,
      price: 25000,
      howToPay: {
        alias: 'pelotaya.cobros',
        cbu: '0000003100000000000001',
        holder: 'Pelota Ya',
        mpLink: 'https://mpago.la/prueba',
        whatsapp: '5492923000000',
      },
    });
    expect(r.body.payments).toEqual([
      {
        id: kept.id,
        amount: 25000,
        method: 'transfer',
        paidOn: today,
        periodFrom: kept.periodFrom,
        periodTo: kept.periodTo,
      },
    ]);
  });

  it('un encargado no lo ve, el dueño de otro club tampoco, y sin sesión menos', async () => {
    expect((await plan('staff')).status).toBe(403);
    expect((await plan('otro-owner')).status).toBe(404);
    expect((await http().get(`/clubs/${club.id}/billing`)).status).toBe(401);
    expect((await plan('otro-owner', other)).body.state).toBe('none');
  });
});
