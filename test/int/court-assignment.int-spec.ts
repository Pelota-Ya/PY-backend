/**
 * Asignación de cancha en reservas web: si el club no deja elegir, la API pone al jugador en la primera cancha libre
 * del mismo deporte, duración y precio, en el orden del club.
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { localToInstant } from '@/availability/core/local-time';
import { publicBookingView } from '@/bookings/booking.views';
import { PublicBookingsService } from '@/bookings/public-bookings.service';
import { Club } from '@/clubs/club.entity';
import { ClubsService, webBookingSettingsOf } from '@/clubs/clubs.service';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const SLUG = 'test-int-asignacion';

describe('Asignación de cancha en reservas web', () => {
  let app: INestApplication;
  let ds: DataSource;
  let service: PublicBookingsService;
  let club: Club;
  let c1: Court, c2: Court, c3: Court;
  // Lunes 30/11/2026 10:00; los turnos son del martes 1/12.
  const now = new Date('2026-11-30T10:00:00-03:00');
  const at = (hour: number) => localToInstant('2026-12-01', hour * 60, TZ);
  let phone = 6000_0200;
  const book = (courtId: string, hour: number) =>
    service.create(club, { courtId, startsAt: at(hour), name: 'Jugador', phone: `11 ${phone++}` }, now);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    service = app.get(PublicBookingsService);
    await ds.getRepository(Club).delete({ slug: SLUG });
    club = await ds.getRepository(Club).save({
      name: 'Club Asignación',
      slug: SLUG,
      address: '-',
      city: '-',
      lifecycle: 'pilot',
      maxActiveBookingsNew: 20,
      maxActiveBookingsKnown: 20,
    });
    const court = (name: string, sortOrder: number, price: number) =>
      ds
        .getRepository(Court)
        .save({ clubId: club.id, name, sortOrder, sportCode: 'futbol5', slotMinutes: 60 })
        .then(async (c) => {
          await ds
            .getRepository(PriceRule)
            .save({ courtId: c.id, dayOfWeek: 2, startMinute: 8 * 60, endMinute: 23 * 60, price });
          return c;
        });
    // Creadas fuera de orden: manda sortOrder, no el orden de alta.
    c2 = await court('Cancha 2', 2, 30000);
    c1 = await court('Cancha 1', 1, 30000);
    c3 = await court('Cancha 3', 3, 45000);
  });

  afterAll(async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    await app.close();
  });

  it('sin elección, cae en la primera libre aunque pida otra', async () => {
    const r = await book(c2.id, 9);
    expect(publicBookingView(r.booking).court.sportName).toBe('Fútbol 5');
    expect(r.booking.courtId).toBe(c1.id);
  });

  it('si la primera está ocupada, pasa a la siguiente con el mismo precio', async () => {
    await book(c1.id, 10);
    const r = await book(c1.id, 10);
    expect(r.booking.courtId).toBe(c2.id);
  });

  it('no la pasa a una cancha con otro precio: avisa que se ocupó', async () => {
    await book(c1.id, 11);
    await book(c1.id, 11);
    await expect(book(c1.id, 11)).rejects.toMatchObject({ response: { code: 'SLOT_TAKEN' } });
    // La cara se puede reservar pidiéndola (el jugador vio ese precio).
    expect((await book(c3.id, 11)).booking.courtId).toBe(c3.id);
  });

  it('dos jugadores a la vez en el mismo horario: los dos entran, en canchas distintas', async () => {
    const [a, b] = await Promise.all([book(c1.id, 12), book(c1.id, 12)]);
    expect(new Set([a.booking.courtId, b.booking.courtId])).toEqual(new Set([c1.id, c2.id]));
  });

  it('el dueño lo prende desde la configuración; un panel viejo que no lo manda no lo cambia', async () => {
    const clubs = app.get(ClubsService);
    const s = webBookingSettingsOf(club);
    expect(s.playersChooseCourt).toBe(false);
    expect((await clubs.updateWebBookingSettings(club.id, { ...s, playersChooseCourt: true })).playersChooseCourt).toBe(
      true,
    );
    const { playersChooseCourt: _omit, ...old } = s;
    expect((await clubs.updateWebBookingSettings(club.id, old)).playersChooseCourt).toBe(true);
    await clubs.updateWebBookingSettings(club.id, s);
  });

  it('con elección, respeta la cancha pedida', async () => {
    await ds.getRepository(Club).update({ id: club.id }, { playersChooseCourt: true });
    club.playersChooseCourt = true;
    expect((await book(c2.id, 13)).booking.courtId).toBe(c2.id);
    await expect(book(c2.id, 13)).rejects.toMatchObject({ response: { code: 'SLOT_TAKEN' } });
  });
});
