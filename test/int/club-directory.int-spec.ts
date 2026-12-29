/**
 * Integración contra Postgres real: directorio de clubes de la landing (GET /public/clubs).
 * Crea sus propios clubes (slug "test-int-dir-*") y los borra al terminar; la base puede tener otros.
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Like, DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { AvailabilityService } from '@/availability/availability.service';
import { localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { Club, type ClubLifecycle } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { ClubDirectoryService } from '@/public/club-directory.service';

const TZ = 'America/Argentina/Buenos_Aires';
const at = (date: string, hhmm: string) =>
  localToInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);

describe('Directorio de clubes de la landing (Postgres)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let svc: ClubDirectoryService;
  // Martes 8/12/2026 19:30.
  const now = new Date('2026-12-08T19:30:00-03:00');

  const makeClub = async (slug: string, lifecycle: ClubLifecycle, withCourt = true) => {
    const club = await ds
      .getRepository(Club)
      .save({ name: slug, slug, address: 'Calle 1', city: 'Pueblo', lifecycle, minLeadMinutes: 0, timezone: TZ });
    if (!withCourt) return { club, court: null };
    const court = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    // Todos los días 18:00–23:00.
    await ds.getRepository(PriceRule).save(
      [0, 1, 2, 3, 4, 5, 6].map((d) => ({
        courtId: court.id,
        dayOfWeek: d,
        startMinute: 18 * 60,
        endMinute: 23 * 60,
        price: 30000,
      })),
    );
    return { club, court };
  };

  const cleanup = () => ds.getRepository(Club).delete({ slug: Like('test-int-dir-%') });

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    await cleanup();

    await makeClub('test-int-dir-piloto', 'pilot');
    const full = await makeClub('test-int-dir-completo', 'active');
    // Completo hoy desde las 20:00 (lo libre que queda empieza después de "ahora").
    await ds.getRepository(Booking).save({
      clubId: full.club.id,
      courtId: full.court!.id,
      startsAt: at('2026-12-08', '20:00'),
      endsAt: at('2026-12-08', '23:00'),
      kind: 'block',
      source: 'manual',
      status: 'confirmed',
      blockReason: 'Torneo',
    } as Partial<Booking>);
    await makeClub('test-int-dir-configurando', 'onboarding');
    await makeClub('test-int-dir-suspendido', 'suspended');
    await makeClub('test-int-dir-sin-canchas', 'pilot', false);
  });

  // Un servicio nuevo por test: la caché en memoria no pasa de uno a otro.
  beforeEach(() => {
    svc = new ClubDirectoryService(
      app.get(AvailabilityService),
      app.get(getRepositoryToken(Club)),
      app.get(getRepositoryToken(Court)),
    );
  });

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  const mine = async () => (await svc.list(now)).filter((c) => c.slug.startsWith('test-int-dir-'));

  it('lista solo los clubes en piloto o activos que tienen canchas', async () => {
    const slugs = (await mine()).map((c) => c.slug).sort();
    expect(slugs).toEqual(['test-int-dir-completo', 'test-int-dir-piloto']);
  });

  it('muestra los próximos libres de hoy, sin los que ya empezaron', async () => {
    const c = (await mine()).find((x) => x.slug === 'test-int-dir-piloto')!;
    expect(c.today).toBe('2026-12-08');
    expect(c.slotsDate).toBe('2026-12-08');
    expect(c.slots.map((s) => s.startsAt)).toEqual(
      ['20:00', '21:00', '22:00'].map((h) => at('2026-12-08', h).toISOString()),
    );
    expect(c.slots[0].sportCode).toBe('futbol5');
    expect(c.sports).toEqual([{ code: 'futbol5', name: expect.any(String) }]);
  });

  it('si hoy está completo, ofrece el primero libre de mañana', async () => {
    const c = (await mine()).find((x) => x.slug === 'test-int-dir-completo')!;
    expect(c.slotsDate).toBe('2026-12-09');
    expect(c.slots.map((s) => s.startsAt)).toEqual([at('2026-12-09', '18:00').toISOString()]);
  });

  it('manda la provincia con su nombre, o null si no está cargada', async () => {
    await ds.getRepository(Club).update({ slug: 'test-int-dir-piloto' }, { province: 'X' });
    const bySlug = new Map((await mine()).map((c) => [c.slug, c.province]));
    expect(bySlug.get('test-int-dir-piloto')).toEqual({ code: 'X', name: 'Córdoba' });
    expect(bySlug.get('test-int-dir-completo')).toBeNull();
  });

  it('no expone datos internos del club', async () => {
    const c = (await mine())[0] as unknown as Record<string, unknown>;
    expect(Object.keys(c).sort()).toEqual(
      ['address', 'city', 'name', 'province', 'slotsDate', 'slots', 'slug', 'sports', 'timezone', 'today'].sort(),
    );
  });
});
