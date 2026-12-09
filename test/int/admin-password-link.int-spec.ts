/**
 * El equipo da de alta un dueño sin contraseña y le manda el link para que la elija él
 * (docs/planes/2026-12-09-link-contrasena-dueno.md): el club queda incompleto hasta que la elige.
 */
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
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { Club } from '@/clubs/club.entity';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const mail = (who: string) => `${who}@test-admin-link.test`;
const TEAM = ['boss', 'sales', 'support'];
const PEOPLE = [...TEAM, 'dueno', 'otro-dueno'].map(mail);
const SLUGS = ['test-admin-link', 'test-admin-link-2'];
const REASON = { reason: 'Alta del club' };

describe('Admin: link de contraseña del dueño', () => {
  let app: INestApplication;
  let ds: DataSource;
  const cookies: Record<string, string> = {};
  let clubId: string;
  let ownerId: string;

  const http = () => request(app.getHttpServer());
  const as = (who: string, req: request.Test) => req.set('Cookie', cookies[who]);
  const linkPath = (club: string, user: string) => `/admin/clubs/${club}/owners/${user}/password-link`;
  const detail = async () => (await as('support', http().get(`/admin/clubs/${clubId}`))).body;
  const listed = async () =>
    (await as('support', http().get(`/admin/clubs?q=${SLUGS[0]}`))).body.items.find(
      (c: { id: string }) => c.id === clubId,
    );
  const clean = async () => {
    const clubs = await ds.getRepository(Club).findBy({ slug: In(SLUGS) });
    if (clubs.length) await ds.getRepository(AdminAudit).delete({ clubId: In(clubs.map((c) => c.id)) });
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.query(`DELETE FROM admin_audit_log WHERE detail->>'email' LIKE '%@test-admin-link.test'`);
    await ds.getRepository(User).delete({ email: In(PEOPLE) });
  };
  const newClub = (slug: string, owner: object) => ({
    id: randomUUID(),
    name: 'Club Sin Clave',
    slug,
    address: 'Calle 1',
    city: 'Pueblo',
    phone: '',
    cancellationHours: 3,
    owner,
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
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const roles = { boss: 'superadmin', sales: 'sales', support: 'support' } as const;
    for (const [who, platformRole] of Object.entries(roles)) {
      await ds.getRepository(User).save({ email: mail(who), name: who, passwordHash, platformRole });
      cookies[who] = (await adminLogin(http, mail(who), PASSWORD)).cookie;
    }
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('el alta acepta al dueño sin contraseña: no entra y el club queda incompleto', async () => {
    const owner = { name: 'Dueño Sin Clave', email: mail('dueno'), phone: '11 6000-8888' };
    const r = await as('boss', http().post('/admin/clubs')).send(newClub(SLUGS[0], owner));
    expect(r.status).toBe(201);
    clubId = r.body.id;
    ownerId = r.body.owners[0].id;
    expect(r.body.owners[0]).toMatchObject({ email: mail('dueno'), hasPassword: false });
    expect(r.body.onboarding).toContainEqual({
      key: 'owner_password',
      label: 'El dueño eligió su contraseña',
      done: false,
    });
    expect((await listed()).ownerWithoutPassword).toBe(true);
    expect(
      (
        await http()
          .post('/auth/login')
          .send({ email: mail('dueno'), password: PASSWORD })
      ).status,
    ).toBe(401);
  });

  it('una contraseña corta en el alta sigue avisando qué corregir', async () => {
    const owner = { name: 'Otro', email: mail('otro-dueno'), password: 'corta' };
    const r = await as('boss', http().post('/admin/clubs')).send(newClub(SLUGS[1], owner));
    expect(r.body.code).toBe('OWNER_PASSWORD');
  });

  it('ventas genera el link: queda en la auditoría con el motivo y sin el link', async () => {
    const r = await as('sales', http().post(linkPath(clubId, ownerId))).send(REASON);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ owner: { name: 'Dueño Sin Clave', phone: '+5491160008888' } });
    expect(new Date(r.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 71 * 3600_000);

    const log = await ds.getRepository(AdminAudit).findBy({ clubId, action: 'password_link_created' });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ reason: 'Alta del club', detail: { userId: ownerId, email: mail('dueno') } });
    expect(JSON.stringify(log[0])).not.toContain(r.body.token);
  });

  it('con el link elige la contraseña y el club deja de estar incompleto', async () => {
    const { token } = (await as('support', http().post(linkPath(clubId, ownerId))).send(REASON)).body;
    expect((await http().post(`/auth/password-link/${token}`).send({ password: 'la-que-eligio' })).status).toBe(200);

    const d = await detail();
    expect(d.owners[0].hasPassword).toBe(true);
    expect(d.onboarding.find((s: { key: string }) => s.key === 'owner_password').done).toBe(true);
    expect((await listed()).ownerWithoutPassword).toBe(false);
  });

  it('sin motivo no se genera', async () => {
    const r = await as('boss', http().post(linkPath(clubId, ownerId))).send({});
    expect(r.status).toBe(400);
  });

  it('sin sesión del equipo no se genera', async () => {
    expect((await http().post(linkPath(clubId, ownerId)).send(REASON)).status).toBe(401);
  });

  it('no se genera para un dueño dado de baja', async () => {
    await ds.getRepository(User).update({ id: ownerId }, { active: false });
    try {
      const r = await as('boss', http().post(linkPath(clubId, ownerId))).send(REASON);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('OWNER_INACTIVE');
    } finally {
      await ds.getRepository(User).update({ id: ownerId }, { active: true });
    }
  });

  it('no se genera para una cuenta del equipo, aunque sea dueña de un club', async () => {
    const sales = await ds.getRepository(User).findOneByOrFail({ email: mail('sales') });
    await ds.query(`INSERT INTO club_members (user_id, club_id, role) VALUES ($1, $2, 'owner')`, [sales.id, clubId]);
    try {
      const r = await as('boss', http().post(linkPath(clubId, sales.id))).send(REASON);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('OWNER_IS_TEAM');
    } finally {
      await ds.query(`DELETE FROM club_members WHERE user_id = $1 AND club_id = $2`, [sales.id, clubId]);
    }
  });

  it('solo para un dueño de ese club', async () => {
    const boss = await ds.getRepository(User).findOneByOrFail({ email: mail('boss') });
    for (const [club, user] of [
      [clubId, boss.id],
      [clubId, randomUUID()],
      [randomUUID(), ownerId],
    ]) {
      expect((await as('boss', http().post(linkPath(club, user))).send(REASON)).status).toBe(404);
    }
  });
});
