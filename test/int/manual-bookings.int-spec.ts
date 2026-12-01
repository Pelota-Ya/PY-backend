/**
 * Turnos cargados a mano desde el panel: no se cargan en días pasados ni fuera del horario de la cancha, y nunca se
 * pisan con otro turno o bloqueo (la constraint lo garantiza).
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { localToInstant } from '@/availability/core/local-time';
import { PanelBookingsService } from '@/bookings/panel-bookings.service';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const SLUG = 'test-int-manual';

describe('Turnos manuales del panel', () => {
  let app: INestApplication;
  let ds: DataSource;
  let service: PanelBookingsService;
  let club: Club;
  let court: Court;
  // "Ahora" fijo: lunes 30/11/2026 20:00. La cancha abre todos los días de 9 a 23.
  const now = new Date('2026-11-30T20:00:00-03:00');
  const at = (date: string, hour: number) => localToInstant(date, hour * 60, TZ);
  const manual = (date: string, hour: number, kind: 'booking' | 'block' = 'booking', minutes = 60) => {
    const startsAt = at(date, hour);
    return service.createManual(
      club,
      null,
      {
        kind,
        courtId: court.id,
        startsAt,
        endsAt: new Date(startsAt.getTime() + minutes * 60_000),
        customerName: 'Cliente Mostrador',
        customerPhone: '11 6400-0001',
        blockReason: 'Lluvia',
      },
      now,
    );
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    service = app.get(PanelBookingsService);
    await ds.getRepository(Club).delete({ slug: SLUG });
    club = await ds
      .getRepository(Club)
      .save({ name: 'Club Manual', slug: SLUG, address: '-', city: '-', lifecycle: 'pilot' });
    court = await ds.getRepository(Court).save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    await ds
      .getRepository(PriceRule)
      .save(
        [0, 1, 2, 3, 4, 5, 6].map((d) => ({
          courtId: court.id,
          dayOfWeek: d,
          startMinute: 9 * 60,
          endMinute: 23 * 60,
          price: 30000,
        })),
      );
  });

  afterAll(async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    await app.close();
  });

  it('no se carga un turno en un día pasado', async () => {
    await expect(manual('2026-11-29', 20)).rejects.toMatchObject({ response: { code: 'PAST_DATE', statusCode: 422 } });
  });

  it('sí se puede cargar un turno de hoy que ya empezó (el encargado anota lo que se jugó)', async () => {
    await expect(manual('2026-11-30', 18)).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('un turno fuera del horario de la cancha se rechaza', async () => {
    await expect(manual('2026-12-01', 7)).rejects.toMatchObject({
      response: { code: 'OUTSIDE_HOURS', statusCode: 422 },
    });
    // Empieza adentro pero termina después del cierre (22:30 + 60 min).
    const startsAt = localToInstant('2026-12-01', 22 * 60 + 30, TZ);
    await expect(
      service.createManual(
        club,
        null,
        {
          kind: 'booking',
          courtId: court.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3600_000),
          customerName: 'Tarde',
          customerPhone: '11 6400-0002',
        },
        now,
      ),
    ).rejects.toMatchObject({ response: { code: 'OUTSIDE_HOURS' } });
  });

  it('no se pisa con un bloqueo', async () => {
    await manual('2026-12-02', 21, 'block', 120);
    await expect(manual('2026-12-02', 22)).rejects.toMatchObject({ response: { code: 'SLOT_TAKEN', statusCode: 409 } });
  });
});
