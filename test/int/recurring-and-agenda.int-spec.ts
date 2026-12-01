/**
 * Integración contra Postgres real: turnos fijos (idempotencia, fechas salteadas, conflictos),
 * turnos de madrugada y la ventana de la agenda. Crea su propio club y lo borra al terminar.
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { AvailabilityService } from '@/availability/availability.service';
import { localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { PanelBookingsService } from '@/bookings/panel-bookings.service';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { RecurringConflict } from '@/recurring-bookings/recurring-conflict.entity';
import { RecurringMaterializerService } from '@/recurring-bookings/recurring-materializer.service';

const TZ = 'America/Argentina/Buenos_Aires';
const SLUG = 'test-int-fijos';
const at = (date: string, hhmm: string) =>
  localToInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);

describe('Turnos fijos, madrugada y agenda (Postgres)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let club: Club;
  let court: Court;
  let rule: RecurringBooking;
  // Lunes 30/11/2026 10:00. Franjas todos los días 18:00–01:00 (cruza medianoche).
  const now = new Date('2026-11-30T10:00:00-03:00');

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    await ds.getRepository(Club).delete({ slug: SLUG });
    club = await ds
      .getRepository(Club)
      .save({ name: 'Club Fijos', slug: SLUG, address: '-', city: '-', lifecycle: 'pilot' });
    court = await ds.getRepository(Court).save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    await ds
      .getRepository(PriceRule)
      .save(
        [0, 1, 2, 3, 4, 5, 6].map((d) => ({
          courtId: court.id,
          dayOfWeek: d,
          startMinute: 18 * 60,
          endMinute: 60,
          price: 38000,
        })),
      );
    const customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Juan', phoneE164: '+5491155551234' });
    // Martes 21:00, 60 min.
    rule = await ds.getRepository(RecurringBooking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: customer.id,
      label: 'Los del laburo',
      dayOfWeek: 2,
      startMinute: 21 * 60,
      durationMinutes: 60,
      startsOn: '2026-11-30',
    });
  });

  afterAll(async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    await app.close();
  });

  it('materializar dos veces no duplica, y una fecha salteada no se vuelve a crear', async () => {
    const svc = app.get(RecurringMaterializerService);
    // Bloqueo el martes 8/12 de 20 a 23 → esa ocurrencia es conflicto.
    await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      startsAt: at('2026-12-08', '20:00'),
      endsAt: at('2026-12-08', '23:00'),
      kind: 'block',
      source: 'manual',
      blockReason: 'Torneo',
    });
    const first = await svc.materialize(now, { clubId: club.id });
    expect(first.created).toBe(3); // 1/12, 15/12, 22/12
    expect(first.conflicts.map((c) => c.date)).toEqual(['2026-12-08']);
    expect(await ds.getRepository(RecurringConflict).count({ where: { recurringBookingId: rule.id } })).toBe(1);

    // El club saltea el 15/12.
    await ds
      .getRepository(Booking)
      .update({ recurringBookingId: rule.id, startsAt: at('2026-12-15', '21:00') }, { status: 'cancelled' });
    const second = await svc.materialize(now, { clubId: club.id });
    expect(second.created).toBe(0);
    expect(await ds.getRepository(Booking).count({ where: { recurringBookingId: rule.id } })).toBe(3);
    expect(await ds.getRepository(RecurringConflict).count({ where: { recurringBookingId: rule.id } })).toBe(1);
  });

  it('el jugador ve el turno de las 00:00 en el día calendario en que empieza', async () => {
    const svc = app.get(AvailabilityService);
    const wed = await svc.calendarDay(club, '2026-12-02', { now });
    const times = wed[0].slots.map((s) => s.startsAt.toISOString());
    expect(times[0]).toBe(at('2026-12-02', '00:00').toISOString()); // madrugada de la franja del martes
  });

  it('se puede reservar un turno de madrugada de la franja de ayer', async () => {
    const svc = app.get(AvailabilityService);
    // Ahora: miércoles 2/12 00:05. El slot 00:00 ya pasó; probamos con uno que todavía no empezó en otra noche.
    const late = new Date('2026-12-02T23:00:00-03:00');
    const slot = await svc.resolveSlot(club, court, at('2026-12-03', '00:00'), late);
    expect(slot.price).toBe(38000);
  });

  it('la agenda del martes incluye su madrugada y no mezcla el miércoles', async () => {
    const { bookings } = await app.get(PanelBookingsService).agenda(club, '2026-12-01');
    await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      startsAt: at('2026-12-02', '19:00'),
      endsAt: at('2026-12-02', '20:00'),
      kind: 'block',
      source: 'manual',
      blockReason: 'Del miércoles',
    });
    const again = await app.get(PanelBookingsService).agenda(club, '2026-12-01');
    expect(again.bookings.length).toBe(bookings.length);
    expect(again.bookings.every((b) => b.startsAt < at('2026-12-02', '01:00'))).toBe(true);
  });

  it('un turno que no empieza en punto (19:15) toma el precio de la franja que lo contiene', async () => {
    expect(await app.get(AvailabilityService).priceAt(club, court.id, at('2026-12-03', '19:15'))).toBe(38000);
    expect(await app.get(AvailabilityService).priceAt(club, court.id, at('2026-12-03', '12:00'))).toBeNull();
  });
});
