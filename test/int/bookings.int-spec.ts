/**
 * Integración contra Postgres real (docker compose up -d + migraciones). La constraint anti-solapamiento
 * solo se puede probar así: con mocks no existe. Crea su propio club y lo borra al terminar.
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { localToInstant } from '@/availability/core/local-time';
import { PublicBookingsService } from '@/bookings/public-bookings.service';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const SLUG = 'test-int-solapamiento';

describe('Reservas contra Postgres', () => {
  let app: INestApplication;
  let ds: DataSource;
  let service: PublicBookingsService;
  let club: Club;
  let court: Court;
  // "Ahora" fijo: lunes 30/11/2026 10:00. Se reserva el martes 1/12 a las 21:00.
  const now = new Date('2026-11-30T10:00:00-03:00');
  const startsAt = localToInstant('2026-12-01', 21 * 60, TZ);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    service = app.get(PublicBookingsService);
    await ds.getRepository(Club).delete({ slug: SLUG });
    club = await ds
      .getRepository(Club)
      .save({ name: 'Club Test', slug: SLUG, address: '-', city: '-', lifecycle: 'pilot' });
    court = await ds.getRepository(Court).save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    await ds
      .getRepository(PriceRule)
      .save({ courtId: court.id, dayOfWeek: 2, startMinute: 18 * 60, endMinute: 23 * 60, price: 38000 });
  });

  afterAll(async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    await app.close();
  });

  it('dos reservas simultáneas del mismo turno: exactamente una gana y la otra recibe SLOT_TAKEN', async () => {
    const results = await Promise.allSettled([
      service.create(club, { courtId: court.id, startsAt, name: 'Equipo A', phone: '11 6000-0101' }, now),
      service.create(club, { courtId: court.id, startsAt, name: 'Equipo B', phone: '11 6000-0102' }, now),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason.getResponse()).toMatchObject({ code: 'SLOT_TAKEN', statusCode: 409 });
  });

  it('cancelar libera el turno para otro jugador', async () => {
    const won = await service.create(
      club,
      { courtId: court.id, startsAt: localToInstant('2026-12-01', 19 * 60, TZ), name: 'A', phone: '11 6000-0103' },
      now,
    );
    await service.cancelByToken(won.manageToken, now);
    await expect(
      service.create(
        club,
        { courtId: court.id, startsAt: localToInstant('2026-12-01', 19 * 60, TZ), name: 'B', phone: '11 6000-0104' },
        now,
      ),
    ).resolves.toBeDefined();
  });

  it('la base rechaza dos turnos pisados aunque se salteen las validaciones del servicio', async () => {
    const repo = ds.getRepository('bookings');
    const base = { clubId: club.id, courtId: court.id, kind: 'block', source: 'manual', status: 'confirmed' };
    await repo.insert({
      ...base,
      startsAt: localToInstant('2026-12-01', 15 * 60, TZ),
      endsAt: localToInstant('2026-12-01', 15 * 60 + 90, TZ),
    });
    await expect(
      repo.insert({
        ...base,
        startsAt: localToInstant('2026-12-01', 16 * 60, TZ),
        endsAt: localToInstant('2026-12-01', 17 * 60, TZ),
      }),
    ).rejects.toMatchObject({ code: '23P01' });
  });
});
