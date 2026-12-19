/**
 * Turnos cargados a mano desde el panel: no se cargan en días pasados ni fuera del horario de la cancha, y nunca se
 * pisan con otro turno o bloqueo (la constraint lo garantiza).
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { localToInstant } from '@/availability/core/local-time';
import { insertBooking } from '@/bookings/booking-insert';
import { PanelBookingsService } from '@/bookings/panel-bookings.service';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Booking } from '@/bookings/booking.entity';
import { Customer } from '@/customers/customer.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { RecurringBookingsService } from '@/recurring-bookings/recurring-bookings.service';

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
    await ds.getRepository(PriceRule).save(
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

  it('sin precio escrito, un turno de 120 min cuesta dos turnos; con precio escrito, ese', async () => {
    const create = (hour: number, price?: number) => {
      const startsAt = localToInstant('2026-12-03', hour * 60, TZ);
      return service.createManual(
        club,
        null,
        {
          kind: 'booking',
          courtId: court.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 2 * 3600_000),
          customerName: 'Largo',
          customerPhone: '11 6400-0003',
          price,
        },
        now,
      );
    };
    await expect(create(10)).resolves.toMatchObject({ price: 60000 });
    await expect(create(14, 45000)).resolves.toMatchObject({ price: 45000 });
  });

  it('no se pisa con un bloqueo', async () => {
    await manual('2026-12-02', 21, 'block', 120);
    await expect(manual('2026-12-02', 22)).rejects.toMatchObject({ response: { code: 'SLOT_TAKEN', statusCode: 409 } });
  });

  it('el club y la web toman el mismo horario a la vez: entra uno y el otro recibe el aviso, sin trabarse', async () => {
    const customer = await ds
      .getRepository(Customer)
      .save({ clubId: club.id, name: 'Jugador Web', phoneE164: '+5491164000099' });
    const startsAt = at('2026-12-08', 21);
    for (let i = 0; i < 15; i++) {
      await ds.getRepository(Booking).delete({ clubId: club.id });
      const results = await Promise.allSettled([
        manual('2026-12-08', 21, 'block'),
        insertBooking(
          ds,
          {
            clubId: club.id,
            courtId: court.id,
            kind: 'booking',
            source: 'web',
            customerId: customer.id,
            price: 30000,
            status: 'confirmed',
            startsAt,
            endsAt: new Date(startsAt.getTime() + 60 * 60_000),
          },
          club.name,
        ),
      ]);
      const failed = results.filter((r) => r.status === 'rejected');
      expect(failed).toHaveLength(1);
      expect(failed[0].reason).toMatchObject({ response: { code: 'SLOT_TAKEN' } });
    }
  });

  it('dura como mucho un día entero: para más está "Bloquear varios"', async () => {
    await expect(manual('2026-12-09', 9, 'block', 24 * 60 + 15)).rejects.toMatchObject({
      response: { code: 'BAD_RANGE' },
    });
    await expect(manual('2026-12-09', 9, 'block', 24 * 60)).resolves.toMatchObject({ kind: 'block' });
  });

  describe('sobre un turno fijo que el job todavía no agendó', () => {
    // Martes a 7 semanas: el job agenda solo 4. Es el tercer martes de enero.
    const FAR = '2027-01-19';
    const clash = { response: { code: 'RECURRING_CLASH', statusCode: 409 } };
    let customer: Customer;
    const fixed = (over: Partial<RecurringBooking> = {}) =>
      ds.getRepository(RecurringBooking).save({
        clubId: club.id,
        courtId: court.id,
        customerId: customer.id,
        label: 'Los del laburo',
        dayOfWeek: 2,
        startMinute: 21 * 60,
        durationMinutes: 60,
        startsOn: '2026-12-01',
        ...over,
      });
    const occurrence = (rule: RecurringBooking, date: string, over: Partial<Booking>) =>
      ds.getRepository(Booking).save({
        clubId: club.id,
        courtId: court.id,
        customerId: customer.id,
        recurringBookingId: rule.id,
        occurrenceDate: date,
        startsAt: at(date, 21),
        endsAt: at(date, 22),
        kind: 'booking',
        source: 'recurring',
        status: 'confirmed',
        ...over,
      } as Partial<Booking>);

    beforeAll(async () => {
      customer = await ds
        .getRepository(Customer)
        .save({ clubId: club.id, name: 'Titular Fijo', phoneE164: '+5491164000077' });
    });

    beforeEach(async () => {
      await ds.getRepository(Booking).delete({ clubId: club.id });
      await ds.getRepository(RecurringBooking).delete({ clubId: club.id });
    });

    it.each(['booking', 'block'] as const)('no se guarda (%s) y dice con cuál choca', async (kind) => {
      await fixed();
      await expect(manual(FAR, 20, kind, 90)).rejects.toMatchObject({
        response: { ...clash.response, message: expect.stringContaining('Los del laburo') as string },
      });
      expect(await ds.getRepository(Booking).countBy({ clubId: club.id })).toBe(0);
    });

    it('los horarios pegados y los otros días quedan libres', async () => {
      await fixed();
      await expect(manual(FAR, 20)).resolves.toMatchObject({ status: 'confirmed' });
      await expect(manual(FAR, 22)).resolves.toMatchObject({ status: 'confirmed' });
      await expect(manual('2027-01-20', 21)).resolves.toMatchObject({ status: 'confirmed' });
    });

    it('una fecha salteada o movida deja libre su horario', async () => {
      const rule = await fixed();
      await occurrence(rule, FAR, { status: 'cancelled' });
      await occurrence(rule, '2027-01-26', {
        occurrenceMoved: true,
        startsAt: at('2027-01-27', 18),
        endsAt: at('2027-01-27', 19),
      });
      await expect(manual(FAR, 21)).resolves.toMatchObject({ status: 'confirmed' });
      await expect(manual('2027-01-26', 21)).resolves.toMatchObject({ status: 'confirmed' });
    });

    it('no molesta si ese día no le toca: otra semana del mes, dado de baja o ya terminado', async () => {
      await fixed({ weeksOfMonth: [1, 2] });
      await fixed({ active: false });
      await fixed({ endsOn: '2027-01-12' });
      await expect(manual(FAR, 21)).resolves.toMatchObject({ status: 'confirmed' });
    });

    it('ve el que empezó el día anterior y cruza la medianoche', async () => {
      await fixed({ startMinute: 23 * 60, durationMinutes: 120 });
      await expect(manual('2027-01-20', 0, 'block')).rejects.toMatchObject(clash);
    });

    it('no mira las otras canchas', async () => {
      const c2 = await ds
        .getRepository(Court)
        .save({ clubId: club.id, name: 'C2', sportCode: 'futbol5', slotMinutes: 60 });
      await fixed({ courtId: c2.id });
      await expect(manual(FAR, 21)).resolves.toMatchObject({ status: 'confirmed' });
    });

    it('hoy se puede anotar algo en un horario de turno fijo que ya empezó (el job no lo va a agendar)', async () => {
      await fixed({ dayOfWeek: 1, startMinute: 18 * 60, startsOn: '2026-11-30' });
      await expect(manual('2026-11-30', 18)).resolves.toMatchObject({ status: 'confirmed' });
    });

    it('un alta de turno fijo y una reserva del mismo cliente a la vez: entra una sola y no se traban', async () => {
      const recurring = app.get(RecurringBookingsService);
      for (let i = 0; i < 5; i++) {
        await ds.getRepository(Booking).delete({ clubId: club.id });
        await ds.getRepository(RecurringBooking).delete({ clubId: club.id });
        const results = await Promise.allSettled([
          manual(FAR, 21),
          recurring.create(
            club,
            {
              id: randomUUID(),
              courtId: court.id,
              dayOfWeek: 2,
              startMinute: 21 * 60,
              customerName: 'Cliente Mostrador',
              customerPhone: '11 6400-0001',
            },
            now,
          ),
        ]);
        const failed = results.filter((r) => r.status === 'rejected');
        expect(failed).toHaveLength(1);
        expect(failed[0].reason).toMatchObject(clash);
      }
    });
  });
  describe('el mismo pedido llega dos veces (el panel cortó a los 10 s y el encargado tocó "Guardar" de nuevo)', () => {
    let court2: Court;
    beforeAll(async () => {
      court2 = await ds
        .getRepository(Court)
        .save({ clubId: club.id, name: 'C2', sportCode: 'futbol5', slotMinutes: 60 });
      await ds.getRepository(PriceRule).save(
        [0, 1, 2, 3, 4, 5, 6].map((d) => ({
          courtId: court2.id,
          dayOfWeek: d,
          startMinute: 9 * 60,
          endMinute: 23 * 60,
          price: 30000,
        })),
      );
    });

    const keyed = (key: string, courtId: string, date: string, hour: number, kind: 'booking' | 'block' = 'booking') => {
      const startsAt = at(date, hour);
      return service.createManual(
        club,
        null,
        {
          kind,
          courtId,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3600_000),
          customerName: 'Cliente Repetido',
          customerPhone: '11 6400-0077',
          blockReason: 'Lluvia',
          idempotencyKey: key,
        },
        now,
      );
    };
    const countWithKey = (key: string) => ds.getRepository(Booking).countBy({ clubId: club.id, idempotencyKey: key });

    it('con la misma clave y el mismo pedido, devuelve la reserva que ya se creó', async () => {
      const key = randomUUID();
      const first = await keyed(key, court.id, '2026-12-05', 19);
      const again = await keyed(key, court.id, '2026-12-05', 19);
      expect(again.id).toBe(first.id);
      expect(again.customer?.name).toBe('Cliente Repetido');
      expect(await countWithKey(key)).toBe(1);
    });

    it('con la misma clave en otra cancha, no crea otra: avisa dónde quedó la primera', async () => {
      const key = randomUUID();
      await keyed(key, court.id, '2026-12-05', 21);
      await expect(keyed(key, court2.id, '2026-12-05', 21)).rejects.toMatchObject({
        response: {
          code: 'ALREADY_SAVED',
          statusCode: 409,
          message: 'Este turno ya se había guardado en C1, el 05/12 a las 21:00. Revisalo en la agenda.',
        },
      });
      expect(await countWithKey(key)).toBe(1);
    });

    it('sirve también para los bloqueos', async () => {
      const key = randomUUID();
      const first = await keyed(key, court2.id, '2026-12-06', 15, 'block');
      await expect(keyed(key, court2.id, '2026-12-06', 15, 'block')).resolves.toMatchObject({ id: first.id });
    });

    it('doble toque: dos envíos iguales a la vez dejan una sola reserva y los dos reciben la misma', async () => {
      const key = randomUUID();
      // El perdedor choca con el turno del ganador (SLOT_TAKEN) o con el índice de la clave: en los dos casos la encuentra.
      const results = await Promise.allSettled([
        keyed(key, court.id, '2026-12-07', 18),
        keyed(key, court.id, '2026-12-07', 18),
      ]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      const ids = results.map((r) => (r as PromiseFulfilledResult<Booking>).value.id);
      expect(ids[0]).toBe(ids[1]);
      expect(await countWithKey(key)).toBe(1);
    });

    it('a la vez con la misma clave en canchas distintas: entra uno y el otro recibe ALREADY_SAVED', async () => {
      const key = randomUUID();
      const results = await Promise.allSettled([
        keyed(key, court.id, '2026-12-07', 20),
        keyed(key, court2.id, '2026-12-07', 20),
      ]);
      const failed = results.filter((r) => r.status === 'rejected');
      expect(failed).toHaveLength(1);
      expect(failed[0].reason).toMatchObject({ response: { code: 'ALREADY_SAVED' } });
      expect(await countWithKey(key)).toBe(1);
    });

    it('la misma clave en otro club crea su propia reserva: nunca devuelve la de este club', async () => {
      const key = randomUUID();
      const mine = await keyed(key, court.id, '2026-12-08', 10);
      const other = await ds
        .getRepository(Club)
        .save({ name: 'Club Otro Manual', slug: `${SLUG}-otro`, address: '-', city: '-', lifecycle: 'pilot' });
      try {
        const otherCourt = await ds
          .getRepository(Court)
          .save({ clubId: other.id, name: 'X1', sportCode: 'futbol5', slotMinutes: 60 });
        await ds.getRepository(PriceRule).save(
          [0, 1, 2, 3, 4, 5, 6].map((d) => ({
            courtId: otherCourt.id,
            dayOfWeek: d,
            startMinute: 9 * 60,
            endMinute: 23 * 60,
            price: 20000,
          })),
        );
        const startsAt = at('2026-12-08', 10);
        const theirs = await service.createManual(
          other,
          null,
          {
            kind: 'booking',
            courtId: otherCourt.id,
            startsAt,
            endsAt: new Date(startsAt.getTime() + 3600_000),
            customerName: 'Cliente Repetido',
            customerPhone: '11 6400-0077',
            idempotencyKey: key,
          },
          now,
        );
        expect(theirs.id).not.toBe(mine.id);
        expect(theirs.clubId).toBe(other.id);
        expect(await countWithKey(key)).toBe(1);
      } finally {
        await ds.getRepository(Club).delete({ id: other.id });
      }
    });

    it('si después del corte corrige el celular, no pisa nada en silencio: avisa que se guardó con otros datos', async () => {
      const key = randomUUID();
      await keyed(key, court.id, '2026-12-10', 12);
      const startsAt = at('2026-12-10', 12);
      await expect(
        service.createManual(
          club,
          null,
          {
            kind: 'booking',
            courtId: court.id,
            startsAt,
            endsAt: new Date(startsAt.getTime() + 3600_000),
            customerName: 'Cliente Repetido',
            customerPhone: '11 6400-0078',
            idempotencyKey: key,
          },
          now,
        ),
      ).rejects.toMatchObject({
        response: { code: 'ALREADY_SAVED', message: expect.stringMatching(/con otros datos/) },
      });
      expect(await countWithKey(key)).toBe(1);
    });

    it('si la cancelaron entre medio, no la devuelve como guardada', async () => {
      const key = randomUUID();
      const first = await keyed(key, court.id, '2026-12-10', 15);
      await ds.getRepository(Booking).update({ id: first.id }, { status: 'cancelled', cancelledAt: now });
      await expect(keyed(key, court.id, '2026-12-10', 15)).rejects.toMatchObject({
        response: { code: 'SAVED_THEN_CANCELLED', statusCode: 409 },
      });
    });

    it('sin clave, cada envío es un pedido nuevo (como hasta ahora)', async () => {
      await manual('2026-12-09', 10);
      await expect(manual('2026-12-09', 10)).rejects.toMatchObject({ response: { code: 'SLOT_TAKEN' } });
    });
  });
});
