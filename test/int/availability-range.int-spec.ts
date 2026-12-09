/**
 * Integración contra Postgres real: disponibilidad de varios días seguidos (semana y mes de la agenda).
 * Tiene que dar exactamente lo mismo que pedir cada día por separado. Crea su propio club y lo borra al terminar.
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { AvailabilityService } from '@/availability/availability.service';
import { localToInstant } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { isApiError } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Customer } from '@/customers/customer.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const SLUG = 'test-int-rango';
const at = (date: string, hhmm: string) =>
  localToInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);

describe('Disponibilidad por rango de días (Postgres)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let svc: AvailabilityService;
  let club: Club;
  let c1: Court;
  let c2: Court;
  // Martes 8/12/2026 19:30: los turnos de antes de esa hora ya pasaron.
  const now = new Date('2026-12-08T19:30:00-03:00');

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    svc = app.get(AvailabilityService);
    await ds.getRepository(Club).delete({ slug: SLUG });
    club = await ds
      .getRepository(Club)
      .save({ name: 'Club Rango', slug: SLUG, address: '-', city: '-', lifecycle: 'pilot', minLeadMinutes: 60 });
    // C1: todos los días 18:00–01:00 (cruza la medianoche), turnos de 60.
    c1 = await ds.getRepository(Court).save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
    await ds.getRepository(PriceRule).save(
      [0, 1, 2, 3, 4, 5, 6].map((d) => ({
        courtId: c1.id,
        dayOfWeek: d,
        startMinute: 18 * 60,
        endMinute: 60,
        price: 30000,
      })),
    );
    // C2: solo sábados 9:00–13:00, turnos de 90.
    c2 = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'C2', sportCode: 'padel', slotMinutes: 90, sortOrder: 1 });
    await ds
      .getRepository(PriceRule)
      .save({ courtId: c2.id, dayOfWeek: 6, startMinute: 9 * 60, endMinute: 13 * 60, price: 20000 });

    const customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Juan', phoneE164: '+5491155550000' });
    const book = (court: Court, from: Date, to: Date, extra: Partial<Booking> = {}) =>
      ds.getRepository(Booking).save({
        clubId: club.id,
        courtId: court.id,
        startsAt: from,
        endsAt: to,
        kind: 'booking',
        source: 'manual',
        status: 'confirmed',
        ...(extra.kind === 'block' ? { blockReason: 'Lluvia' } : { customerId: customer.id }),
        ...extra,
      } as Partial<Booking>);
    // Martes 8: 21:00–22:30 (pisa dos turnos de 60).
    await book(c1, at('2026-12-08', '21:00'), at('2026-12-08', '22:30'));
    // Madrugada del miércoles 9 (00:00): es de la jornada del martes.
    await book(c1, at('2026-12-09', '00:00'), at('2026-12-09', '01:00'));
    // Viernes 11: bloqueo toda la noche.
    await book(c1, at('2026-12-11', '18:00'), at('2026-12-12', '01:00'), { kind: 'block' });
    // Jueves 10: cancelada, no ocupa.
    await book(c1, at('2026-12-10', '20:00'), at('2026-12-10', '21:00'), { status: 'cancelled' });
    // Sábado 12: C2 a las 10:30.
    await book(c2, at('2026-12-12', '10:30'), at('2026-12-12', '12:00'));
  });

  afterAll(async () => {
    await ds.getRepository(Club).delete({ slug: SLUG });
    await app.close();
  });

  const simple = (days: Awaited<ReturnType<AvailabilityService['day']>>) =>
    days.map((d) => ({
      court: d.court.id,
      slots: d.slots.map((s) => [s.startsAt.toISOString(), s.endsAt.toISOString(), s.price, s.available]),
    }));

  it('una semana da lo mismo que pedir cada día de la jornada por separado', async () => {
    const week = await svc.range(club, '2026-12-07', 7, { now, ignoreLead: true });
    expect(week.map((d) => d.date)).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
    for (const d of week) {
      const one = await svc.day(club, d.date, { now, ignoreLead: true });
      expect(simple(d.courts)).toEqual(simple(one));
    }
  });

  it('la madrugada queda en la jornada del día anterior y las reservas ocupan lo que pisan', async () => {
    // Visto desde el lunes, para que nada de la semana haya pasado.
    const monday = new Date('2026-12-07T10:00:00-03:00');
    const [tue, , thu, fri, sat] = await svc.range(club, '2026-12-08', 5, { now: monday, ignoreLead: true });
    const freeAt = (courts: typeof tue.courts, court: Court) =>
      courts
        .find((c) => c.court.id === court.id)!
        .slots.filter((s) => s.available)
        .map((s) => s.startsAt.getTime());

    // Martes: libres 18, 19, 20 y 23. Ocupados 21 y 22 (la de 90) y 00 (madrugada del miércoles).
    expect(freeAt(tue.courts, c1)).toEqual(
      ['18:00', '19:00', '20:00', '23:00'].map((h) => at('2026-12-08', h).getTime()),
    );
    // Jueves: la cancelada no ocupa.
    expect(freeAt(thu.courts, c1)).toHaveLength(7);
    // Viernes: el bloqueo ocupa toda la jornada.
    expect(freeAt(fri.courts, c1)).toEqual([]);
    // Sábado, C2 de 90: 9:00 libre, 10:30 ocupado (13:00 cierra, no entra un tercero).
    expect(freeAt(sat.courts, c2)).toEqual([at('2026-12-12', '09:00').getTime()]);
  });

  it('una cancha sin franjas ese día no tiene horarios', async () => {
    const [mon] = await svc.range(club, '2026-12-07', 1, { now, ignoreLead: true });
    expect(mon.courts.find((c) => c.court.id === c2.id)!.slots).toEqual([]);
  });

  it('lo que ya empezó nunca está libre; la anticipación mínima solo cuenta sin ignoreLead', async () => {
    const slotAt = async (hhmm: string, ignoreLead: boolean) => {
      const [tue] = await svc.range(club, '2026-12-08', 1, { now, ignoreLead });
      return tue.courts
        .find((c) => c.court.id === c1.id)!
        .slots.find((s) => s.startsAt.getTime() === at('2026-12-08', hhmm).getTime())!;
    };
    // 19:30: el de las 19 ya empezó.
    expect(await slotAt('19:00', true)).toMatchObject({ available: false, unavailable: 'past' });
    // El de las 20 empieza en 30 min: el panel lo ofrece, la web no (anticipación mínima del club).
    expect(await slotAt('20:00', true)).toMatchObject({ available: true });
    expect(await slotAt('20:00', false)).toMatchObject({ available: false, unavailable: 'too_soon' });
  });

  it.each([
    ['fecha inválida', '2026-02-30', 7, 'BAD_DATE'],
    ['cero días', '2026-12-07', 0, 'BAD_RANGE'],
    ['más de 31 días', '2026-12-07', 32, 'BAD_RANGE'],
  ])('rechaza %s', async (_name, from, days, code) => {
    const err = await svc.range(club, from, days, { now }).catch((e: unknown) => e);
    expect(isApiError(err, code)).toBe(true);
  });
});
