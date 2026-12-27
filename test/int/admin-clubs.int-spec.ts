/**
 * Backoffice del equipo, por HTTP: sesiones separadas (panel / admin), roles, alta completa de un club
 * hasta que se puede reservar, y auditoría.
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
import { ClubMember } from '@/clubs/club-member.entity';
import { ClubImage } from '@/club-images/club-image.entity';
import { Customer } from '@/customers/customer.entity';
import { Booking } from '@/bookings/booking.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { StorageService } from '@/storage/storage.service';
import { User } from '@/users/user.entity';
import { adminLogin } from './admin-login';

const PASSWORD = 'una-clave-de-prueba';
const mail = (who: string) => `${who}@test-admin-clubs.test`;
const PEOPLE = ['boss', 'sales', 'support', 'owner'].map(mail);
const SLUGS = ['test-admin-club', 'test-admin-club-2'];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const PUBLIC_URL = 'https://fotos.test/club-images';

/** Un alta: lleva el id que genera el formulario. */
const fresh = <T extends object>(body: T) => ({ id: randomUUID(), ...body });

describe('Admin: clubes', () => {
  let app: INestApplication;
  let ds: DataSource;
  const cookies: Record<string, string> = {};
  let clubId: string;

  const http = () => request(app.getHttpServer());
  const login = async (path: string, email: string) => {
    const r = await http().post(path).send({ email, password: PASSWORD });
    return { status: r.status, cookie: (r.headers['set-cookie']?.[0] ?? '').split(';')[0] };
  };
  const clean = async () => {
    const clubs = await ds.getRepository(Club).findBy({ slug: In(SLUGS) });
    if (clubs.length) await ds.getRepository(AdminAudit).delete({ clubId: In(clubs.map((c) => c.id)) });
    await ds.getRepository(Club).delete({ slug: In(SLUGS) });
    await ds.query(`DELETE FROM admin_audit_log WHERE detail->>'email' LIKE '%@test-admin-clubs.test'`);
    await ds.getRepository(User).delete({ email: In([...PEOPLE, mail('dueno'), mail('encargado')]) });
  };

  const club = {
    name: 'Club Test Admin',
    slug: SLUGS[0],
    address: 'Calle 1',
    city: 'Pueblo',
    phone: '',
    cancellationHours: 3,
  };
  const court = {
    name: 'Cancha 1',
    sportCode: 'futbol5',
    slotMinutes: 60,
    schedule: [{ days: ALL_DAYS, startMinute: 0, endMinute: 1440, price: 30000 }],
  };

  beforeAll(async () => {
    // En CI no hay almacenamiento: las URLs de las fotos salen de esta base.
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StorageService)
      .useValue({ publicUrl: (key: string) => `${PUBLIC_URL}/${key}` })
      .compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    await clean();
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const roles = { boss: 'superadmin', sales: 'sales', support: 'support', owner: null } as const;
    for (const [who, platformRole] of Object.entries(roles)) {
      await ds.getRepository(User).save({ email: mail(who), name: who, passwordHash, platformRole });
    }
    for (const who of ['boss', 'sales', 'support']) cookies[who] = (await adminLogin(http, mail(who), PASSWORD)).cookie;
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  describe('acceso', () => {
    it('un usuario de club no entra al admin, y el intento queda registrado', async () => {
      expect(await login('/admin/auth/login', mail('owner'))).toEqual({ status: 401, cookie: '' });
      const log = await ds.getRepository(AdminAudit).findBy({ action: 'login_failed' });
      expect(log.some((l) => l.detail.email === mail('owner'))).toBe(true);
    });

    it('la sesión del panel no abre el admin ni la del admin el panel, aunque se cambie el nombre de la cookie', async () => {
      const panel = (await login('/auth/login', mail('boss'))).cookie;
      const asAdmin = panel.replace('py_session=', 'py_admin_session=');
      const asPanel = cookies.boss.replace('py_admin_session=', 'py_session=');
      for (const cookie of [panel, asAdmin]) {
        expect((await http().get('/admin/clubs').set('Cookie', cookie)).status).toBe(401);
      }
      for (const cookie of [cookies.boss, asPanel]) {
        expect((await http().get('/auth/me').set('Cookie', cookie)).status).toBe(401);
      }
      expect((await http().get('/auth/me').set('Cookie', panel)).status).toBe(200);
      expect((await http().get('/admin/auth/me').set('Cookie', cookies.boss)).body.platformRole).toBe('superadmin');
    });

    it('soporte y ventas leen; escribe solo un superadmin', async () => {
      for (const cookie of [cookies.support, cookies.sales]) {
        expect((await http().get('/admin/clubs').set('Cookie', cookie)).status).toBe(200);
        expect((await http().post('/admin/clubs').set('Cookie', cookie).send(fresh(club))).status).toBe(403);
        const path = `/admin/clubs/${randomUUID()}/owners`;
        expect((await http().post(path).set('Cookie', cookie).send({})).status).toBe(403);
      }
    });
  });

  describe('la visita de venta: del formulario al primer turno', () => {
    const owner = { name: 'Dueña Nueva', email: mail('dueno'), phone: '11 6000-7777', password: PASSWORD };

    it('crea el club con su dueño; el dueño entra a su panel', async () => {
      const r = await http()
        .post('/admin/clubs')
        .set('Cookie', cookies.boss)
        .send(fresh({ ...club, notes: 'Dueño amable', owner }));
      expect(r.status).toBe(201);
      clubId = r.body.id;
      expect(r.body).toMatchObject({
        lifecycle: 'onboarding',
        notes: 'Dueño amable',
        owners: [{ email: mail('dueno') }],
      });
      const panel = await login('/auth/login', mail('dueno'));
      const home = await http().get(`/clubs/${clubId}`).set('Cookie', panel.cookie);
      expect(home.status).toBe(200);
      expect(JSON.stringify(home.body)).not.toContain('Dueño amable'); // las notas son internas
    });

    it('con una cancha cargada, el link público ya ofrece turnos', async () => {
      const body = fresh(court);
      const save = () => http().post(`/admin/clubs/${clubId}/courts`).set('Cookie', cookies.boss).send(body);
      await save();
      const r = await save(); // reintento: se cortó la señal y no llegó la primera respuesta
      expect(r.body.courts).toHaveLength(1);
      expect(r.status).toBe(201);
      expect(r.body.courts[0]).toMatchObject({ name: 'Cancha 1', schedule: court.schedule });
      const pub = await http().get(`/public/clubs/${SLUGS[0]}`);
      expect(pub.body.courts).toHaveLength(1);
      expect(JSON.stringify(pub.body)).not.toContain('Dueño amable');
      const day = await http().get(`/public/clubs/${SLUGS[0]}/availability?date=${pub.body.today}`);
      expect(day.body.courts[0].slots.length).toBeGreaterThan(0);
    });

    it('un link repetido, un horario que se pisa o una contraseña corta del dueño avisan qué corregir', async () => {
      const post = (path: string, body: object) => http().post(path).set('Cookie', cookies.boss).send(fresh(body));
      expect((await post('/admin/clubs', club)).body.code).toBe('SLUG_TAKEN');
      const second = { ...club, slug: SLUGS[1] };
      const shortPassword = { name: 'Otro', email: 'nuevo@test-admin-clubs.test', password: 'corta' };
      expect((await post('/admin/clubs', { ...second, owner: shortPassword })).body.code).toBe('OWNER_PASSWORD');
      expect((await post('/admin/clubs', { ...second, slug: 'privacidad' })).status).toBe(400);
      const overlap = {
        ...court,
        schedule: [...court.schedule, { days: [2], startMinute: 600, endMinute: 900, price: 1 }],
      };
      expect((await post(`/admin/clubs/${clubId}/courts`, overlap)).body.message).toContain('martes');
    });

    it('reintentar el alta no crea otro club; un dueño con usuario se suma y conserva su contraseña', async () => {
      const email = mail('dueno').toUpperCase();
      const body = fresh({ ...club, slug: SLUGS[1], owner: { name: 'Otro nombre', email, password: 'otra-clave' } });
      const save = (b: object) => http().post('/admin/clubs').set('Cookie', cookies.boss).send(b);
      expect((await save(body)).body.code).toBe('OWNER_EXISTS');
      const ok = { ...body, owner: { name: 'Otro nombre', email } };
      expect((await save(ok)).status).toBe(201);
      expect((await save(ok)).body.id).toBe(body.id);
      expect((await login('/auth/login', mail('dueno'))).status).toBe(200);
    });

    it('una cuenta que no es dueña de ningún club pierde su contraseña al sumarla como dueño', async () => {
      // La pudo crear otro dueño al invitarla como encargado: ese dueño sabe la contraseña.
      const passwordHash = await bcrypt.hash(PASSWORD, 4);
      await ds.getRepository(User).save({ email: mail('encargado'), name: 'Encargado', passwordHash });
      const r = await http()
        .post(`/admin/clubs/${clubId}/owners`)
        .set('Cookie', cookies.boss)
        .send({ name: 'Encargado', email: mail('encargado') });
      expect(r.status).toBeLessThan(300);
      expect((await login('/auth/login', mail('encargado'))).status).toBe(401);
    });
  });

  describe('mensajes y búsqueda del admin en el celular', () => {
    const boss = (req: request.Test) => req.set('Cookie', cookies.boss);

    it('un texto largo dice el tope, sin la ruta del campo adelante', async () => {
      const long = await boss(http().post('/admin/clubs')).send(
        fresh({ ...club, slug: SLUGS[1], name: 'x'.repeat(93) }),
      );
      expect(long.body.message).toBe('El nombre del club puede tener hasta 80 letras.');
      const owner = { name: 'y'.repeat(90), email: 'z@test-admin-clubs.test', password: PASSWORD };
      const nested = await boss(http().post('/admin/clubs')).send(fresh({ ...club, slug: SLUGS[1], owner }));
      expect(nested.body.message).toBe('El nombre del dueño puede tener hasta 80 letras.');
    });

    it('el teléfono mal escrito dice si es el del club o el del dueño', async () => {
      const bad = { ...club, slug: SLUGS[1], phone: '123' };
      expect((await boss(http().post('/admin/clubs')).send(fresh(bad))).body.code).toBe('CLUB_PHONE');
      const owner = { name: 'Otra', email: 'z@test-admin-clubs.test', phone: '123', password: PASSWORD };
      const r = await boss(http().post('/admin/clubs')).send(fresh({ ...club, slug: SLUGS[1], owner }));
      expect(r.body.code).toBe('OWNER_PHONE');
    });

    it('sumar dos veces al mismo dueño avisa y no deja otra entrada en la auditoría', async () => {
      const before = await ds.getRepository(AdminAudit).countBy({ clubId, action: 'club_owner_added' });
      const r = await boss(http().post(`/admin/clubs/${clubId}/owners`)).send({ name: 'Igual', email: mail('dueno') });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('OWNER_ALREADY_IN_CLUB');
      expect(await ds.getRepository(AdminAudit).countBy({ clubId, action: 'club_owner_added' })).toBe(before);
    });

    it('la búsqueda ignora tildes y mayúsculas', async () => {
      await ds.getRepository(Club).update({ id: clubId }, { city: 'Pigüé' });
      const found = await boss(http().get('/admin/clubs?q=PIGUE'));
      expect(found.body.items.map((c: { id: string }) => c.id)).toContain(clubId);
    });
  });

  describe('edición', () => {
    it('editar pide motivo y guarda el antes y el después', async () => {
      const put = (body: object) => http().put(`/admin/clubs/${clubId}`).set('Cookie', cookies.boss).send(body);
      expect((await put({ ...club, name: 'Nuevo nombre' })).status).toBe(400);
      const r = await put({ ...club, name: 'Nuevo nombre', reason: 'Corrección de datos' });
      expect(r.body.name).toBe('Nuevo nombre');
      const log = await ds.getRepository(AdminAudit).findOneByOrFail({ clubId, action: 'club_updated' });
      expect(log).toMatchObject({
        reason: 'Corrección de datos',
        detail: { before: { name: club.name }, after: { name: 'Nuevo nombre' } },
      });
    });

    it('guarda la provincia, la conserva si no viene y rechaza una que no existe', async () => {
      const put = (body: object) =>
        http()
          .put(`/admin/clubs/${clubId}`)
          .set('Cookie', cookies.boss)
          .send({ ...club, reason: 'Corrección de datos', ...body });
      expect((await put({ province: 'X' })).body.province).toBe('X');
      expect((await put({})).body.province).toBe('X');
      expect((await put({ province: 'I' })).status).toBe(400);
    });

    it('no se desactiva una cancha con turnos por jugar', async () => {
      const courtId = (await http().get(`/admin/clubs/${clubId}`).set('Cookie', cookies.boss)).body.courts[0].id;
      const customer = await ds.getRepository(Customer).save({ clubId, name: 'Ana', phoneE164: '+5491160007778' });
      const startsAt = new Date(Date.now() + 24 * 3600_000);
      const booking = await ds.getRepository(Booking).save({
        clubId,
        courtId,
        customerId: customer.id,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3600_000),
        source: 'manual',
        price: 1,
      });
      const put = () =>
        http()
          .put(`/admin/clubs/${clubId}/courts/${courtId}`)
          .set('Cookie', cookies.boss)
          .send({ ...court, active: false, reason: 'Se rompió' });
      expect((await put()).body.code).toBe('COURT_HAS_BOOKINGS');
      await ds.getRepository(Booking).delete({ id: booking.id });
      const rule = { clubId, courtId, customerId: customer.id, dayOfWeek: 2, startMinute: 1200, durationMinutes: 60 };
      const recurring = await ds.getRepository(RecurringBooking).save({ ...rule, startsOn: '2026-01-01' });
      expect((await put()).body.code).toBe('COURT_HAS_BOOKINGS'); // un turno fijo también la frena
      await ds.getRepository(RecurringBooking).delete({ id: recurring.id });
      expect((await put()).body.courts[0].active).toBe(false);
    });

    it('dar de baja saca el link del aire y se puede revertir', async () => {
      const set = (lifecycle: string) =>
        http()
          .patch(`/admin/clubs/${clubId}/lifecycle`)
          .set('Cookie', cookies.boss)
          .send({ lifecycle, reason: 'Prueba' });
      expect((await set('churned')).status).toBe(200);
      expect((await http().get(`/public/clubs/${SLUGS[0]}`)).status).toBe(404);
      expect((await set('pilot')).body.lifecycle).toBe('pilot');
      expect((await http().get(`/public/clubs/${SLUGS[0]}`)).status).toBe(200);
    });

    it('suspendido: el jugador ve que está pausado y el WhatsApp para reservar igual', async () => {
      const set = (lifecycle: string) =>
        http()
          .patch(`/admin/clubs/${clubId}/lifecycle`)
          .set('Cookie', cookies.boss)
          .send({ lifecycle, reason: 'Prueba' });
      await ds.getRepository(Club).update({ id: clubId }, { phone: '+5492926456789' });
      await set('suspended');
      const r = await http().get(`/public/clubs/${SLUGS[0]}`);
      expect(r.status).toBe(410);
      expect(r.body).toMatchObject({ code: 'CLUB_SUSPENDED', details: { phone: '+5492926456789' } });
      expect(r.body.message).toContain('Escribiles por WhatsApp');
      await ds.getRepository(Club).update({ id: clubId }, { phone: null });
      const sinPhone = await http().get(`/public/clubs/${SLUGS[0]}`);
      expect(sinPhone.body.details).toEqual({ phone: null });
      expect(sinPhone.body.message).not.toContain('WhatsApp');
      await set('pilot');
    });
  });

  it('la ficha muestra el logo, el banner y las fotos que subi� el club, en su orden, a todo el equipo', async () => {
    const detail = (who = 'support') => http().get(`/admin/clubs/${clubId}`).set('Cookie', cookies[who]);
    expect((await detail()).body.images).toEqual({ logo: null, banner: null, photos: [] });
    const key = () => `img/${randomUUID()}.webp`;
    const [logo, second, first] = [key(), key(), key()];
    await ds.getRepository(ClubImage).insert([
      { clubId, kind: 'logo', storageKey: logo, width: 512, height: 512, position: 0 },
      { clubId, kind: 'photo', storageKey: second, width: 1200, height: 1600, position: 1 },
      { clubId, kind: 'photo', storageKey: first, width: 1600, height: 900, position: 0 },
    ]);
    const { images } = (await detail()).body;
    expect(images).toEqual({
      logo: { url: `${PUBLIC_URL}/${logo}`, width: 512, height: 512 },
      banner: null,
      photos: [
        { id: expect.any(String), url: `${PUBLIC_URL}/${first}`, width: 1600, height: 900 },
        { id: expect.any(String), url: `${PUBLIC_URL}/${second}`, width: 1200, height: 1600 },
      ],
    });
    for (const who of ['sales', 'boss']) expect((await detail(who)).body.images).toEqual(images);
  });

  it('"en riesgo": un piloto con 7 días sin usar el panel, sí; con 6, no', async () => {
    const atRisk = async (days: number) => {
      await ds
        .getRepository(ClubMember)
        .update({ clubId }, { lastActiveAt: new Date(Date.now() - days * 24 * 3600_000) });
      const r = await http().get('/admin/clubs?atRisk=true&q=test-admin-club').set('Cookie', cookies.support);
      return r.body.items.some((c: { id: string }) => c.id === clubId);
    };
    expect(await atRisk(7)).toBe(true);
    expect(await atRisk(6)).toBe(false);
    // Recién dado de alta y todavía sin entrar: no es un abandono.
    await ds.getRepository(ClubMember).update({ clubId }, { lastActiveAt: null });
    const r = await http().get('/admin/clubs?atRisk=true&q=test-admin-club').set('Cookie', cookies.support);
    expect(r.body.items).toEqual([]);
  });
});
