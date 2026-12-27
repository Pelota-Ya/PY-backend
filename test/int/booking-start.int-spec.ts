/**
 * "Empezó": la hora real de inicio del turno se guarda, se corrige y se deshace. Es informativa (no mueve el turno)
 * y cuenta como "vino": con ella no se marca "no vino".
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { Booking } from '@/bookings/booking.entity';
import { BookingOutcomesService } from '@/bookings/booking-outcomes.service';
import { panelBookingView } from '@/bookings/booking.views';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { CustomersService } from '@/customers/customers.service';

const SLUGS = ['test-int-empezo', 'test-int-empezo-otro'];

describe('Empezó: hora real de inicio (Postgres)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let outcomes: BookingOutcomesService;
  let club: Club;
  let otherClub: Club;
  let court: Court;
  let seq = 0;
  // Turno de 21:00 a 22:00 del martes 2/12/2026 (hora argentina).
  const startsAt = new Date('2026-12-02T21:00:00-03:00');
  const endsAt = new Date('2026-12-02T22:00:00-03:00');
  const t = (hhmm: string) => new Date(`2026-12-02T${hhmm}:00-03:00`);

  async function booking(patch: Partial<Booking> = {}) {
    const customer = await app
      .get(CustomersService)
      .upsertByPhone(club.id, 'Martín Gómez', `11 63${String(++seq).padStart(2, '0')}-0000`, { overwriteName: false });
    // Cada turno en su propio día para no chocar con la constraint de solapamiento.
    const shift = seq * 24 * 3600_000;
    const b = await ds.getRepository(Booking).save({
      clubId: club.id,
      courtId: court.id,
      customerId: customer.id,
      startsAt: new Date(startsAt.getTime() + shift),
      endsAt: new Date(endsAt.getTime() + shift),
      price: 30000,
      kind: 'booking',
      source: 'web',
      status: 'confirmed',
      ...patch,
    });
    return { b, shift, at: (hhmm: string) => new Date(t(hhmm).getTime() + shift) };
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
    ds = app.get(DataSource);
    outcomes = app.get(BookingOutcomesService);
    for (const slug of SLUGS) await ds.getRepository(Club).delete({ slug });
    const repo = ds.getRepository(Club);
    club = await repo.save({ name: 'Club Empezó', slug: SLUGS[0], address: '-', city: '-', lifecycle: 'pilot' });
    otherClub = await repo.save({ name: 'Otro', slug: SLUGS[1], address: '-', city: '-', lifecycle: 'pilot' });
    court = await ds.getRepository(Court).save({ clubId: club.id, name: 'C1', sportCode: 'futbol5', slotMinutes: 60 });
  });

  afterAll(async () => {
    for (const slug of SLUGS) await ds.getRepository(Club).delete({ slug });
    await app.close();
  });

  it('"Empezó" a las 21:12 guarda esa hora y no mueve el turno reservado', async () => {
    const { b, at } = await booking();
    const started = await outcomes.start(club, b.id, undefined, at('21:12'));
    expect(started.startedAt).toEqual(at('21:12'));
    const saved = await ds.getRepository(Booking).findOneByOrFail({ id: b.id });
    expect({ startsAt: saved.startsAt, endsAt: saved.endsAt, startedAt: saved.startedAt }).toEqual({
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      startedAt: at('21:12'),
    });
    expect(panelBookingView(saved, new Map(), new Map()).startedAt).toBe(at('21:12').toISOString());
  });

  it('si dos encargados marcan "Empezó", queda la hora del primero', async () => {
    const { b, at } = await booking();
    await outcomes.start(club, b.id, undefined, at('21:02'));
    const second = await outcomes.start(club, b.id, undefined, at('21:03'));
    expect(second.startedAt).toEqual(at('21:02'));
  });

  it('se corrige la hora ("empezaron hace 10 min") y se deshace', async () => {
    const { b, at } = await booking();
    await outcomes.start(club, b.id, undefined, at('21:35'));
    const fixed = await outcomes.start(club, b.id, at('21:25'), at('21:36'));
    expect(fixed.startedAt).toEqual(at('21:25'));
    const undone = await outcomes.unstart(club, b.id);
    expect(undone.startedAt).toBeNull();
  });

  it.each([
    ['más de 15 min antes del turno', undefined, '20:40'],
    ['una hora de inicio en el futuro', '21:30', '21:20'],
    ['una hora anterior a 15 min antes del turno', '20:30', '21:10'],
    ['un turno que ya terminó', '22:00', '22:05'],
  ])('rechaza %s', async (_, startedAt, now) => {
    const { b, at } = await booking();
    await expect(outcomes.start(club, b.id, startedAt ? at(startedAt) : undefined, at(now))).rejects.toMatchObject({
      response: { code: 'INVALID_STARTED_AT', statusCode: 422 },
    });
  });

  it('acepta una hora apenas adelantada (reloj del celular) y guarda "ahora"', async () => {
    const { b, at } = await booking();
    const now = at('21:10');
    const started = await outcomes.start(club, b.id, new Date(now.getTime() + 30_000), now);
    expect(started.startedAt).toEqual(now);
  });

  it('no se empieza un turno cancelado ni de otro club', async () => {
    const { b, at } = await booking({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: 'club' });
    await expect(outcomes.start(club, b.id, undefined, at('21:05'))).rejects.toMatchObject({
      response: { code: 'NOT_ACTIVE' },
    });
    const { b: b2, at: at2 } = await booking();
    await expect(outcomes.start(otherClub, b2.id, undefined, at2('21:05'))).rejects.toMatchObject({
      response: { code: 'NOT_FOUND' },
    });
  });

  it('no se deshace "Empezó" de otro club', async () => {
    const { b, at } = await booking();
    await outcomes.start(club, b.id, undefined, at('21:05'));
    await expect(outcomes.unstart(otherClub, b.id)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });

  it('no se marca "Empezó" en un turno de hace más de 7 días', async () => {
    const { b, at } = await booking();
    await expect(
      outcomes.start(club, b.id, at('21:10'), new Date(at('21:10').getTime() + 8 * 24 * 3600_000)),
    ).rejects.toMatchObject({ response: { code: 'TOO_OLD' } });
  });

  it('si otro encargado marca "Empezó" mientras se marca "no vino", gana "Empezó"', async () => {
    const { b, at } = await booking();
    // "No vino" leyó la reserva sin startedAt; justo antes de su UPDATE, otro encargado marca "Empezó".
    const repo = ds.getRepository(Booking);
    const findOneBy = repo.findOneBy.bind(repo);
    const original = ds.manager.getRepository.bind(ds.manager);
    const spy = jest.spyOn(ds.manager, 'getRepository');
    let first = true;
    spy.mockImplementation(((target: unknown) => {
      const r = original(target as typeof Booking);
      if (target === Booking && first) {
        first = false;
        return Object.assign(Object.create(r), {
          findOneBy: async (w: object) => {
            const found = await findOneBy(w);
            await repo.update({ id: b.id }, { startedAt: at('21:05') });
            return found;
          },
        });
      }
      return r;
    }) as typeof ds.manager.getRepository);
    try {
      await expect(outcomes.markNoShow(club, b.id, at('21:40'))).rejects.toMatchObject({
        response: { code: 'ALREADY_STARTED' },
      });
    } finally {
      spy.mockRestore();
    }
    expect((await repo.findOneByOrFail({ id: b.id })).status).toBe('confirmed');
  });

  it('"Empezó" cuenta como "vino": no se puede marcar "no vino" hasta deshacerlo', async () => {
    const { b, at } = await booking();
    await outcomes.start(club, b.id, undefined, at('21:05'));
    await expect(outcomes.markNoShow(club, b.id, at('21:40'))).rejects.toMatchObject({
      response: { code: 'ALREADY_STARTED', statusCode: 409 },
    });
    await outcomes.unstart(club, b.id);
    await expect(outcomes.markNoShow(club, b.id, at('21:40'))).resolves.toMatchObject({ status: 'no_show' });
  });
  it('"Terminó" guarda la hora, no mueve el turno y el segundo encargado ve la del primero', async () => {
    const { b, at } = await booking();
    await outcomes.start(club, b.id, undefined, at('21:05'));
    const ended = await outcomes.end(club, b.id, at('22:14'));
    expect(ended.endedAt).toEqual(at('22:14'));
    expect((await outcomes.end(club, b.id, at('22:20'))).endedAt).toEqual(at('22:14'));
    const saved = await ds.getRepository(Booking).findOneByOrFail({ id: b.id });
    expect({ startsAt: saved.startsAt, endsAt: saved.endsAt, status: saved.status }).toEqual({
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      status: 'confirmed',
    });
    expect(panelBookingView(saved, new Map(), new Map()).endedAt).toBe(at('22:14').toISOString());
  });

  it('"Terminó" se deshace, y deshacer "Empezó" también lo borra', async () => {
    const { b, at } = await booking();
    await outcomes.start(club, b.id, undefined, at('21:05'));
    await outcomes.end(club, b.id, at('22:10'));
    expect((await outcomes.unend(club, b.id, at('22:12'))).endedAt).toBeNull();
    await outcomes.end(club, b.id, at('22:10'));
    const back = await outcomes.unstart(club, b.id);
    expect({ startedAt: back.startedAt, endedAt: back.endedAt }).toEqual({ startedAt: null, endedAt: null });
  });

  it('no se termina un turno sin "Empezó", un bloqueo, uno cancelado ni uno de otro club', async () => {
    const { b, at } = await booking();
    await expect(outcomes.end(club, b.id, at('22:10'))).rejects.toMatchObject({
      response: { code: 'NOT_STARTED', statusCode: 409 },
    });
    const { b: block } = await booking({ kind: 'block', customerId: null, blockReason: 'Lluvia', price: 0 });
    await expect(outcomes.end(club, block.id, at('22:10'))).rejects.toMatchObject({
      response: { code: 'NOT_A_BOOKING' },
    });
    const { b: gone, at: at2 } = await booking({
      status: 'cancelled',
      cancelledAt: new Date(),
      cancelledBy: 'club',
      startedAt: new Date(),
    });
    await expect(outcomes.end(club, gone.id, at2('22:10'))).rejects.toMatchObject({ response: { code: 'NOT_ACTIVE' } });
    await outcomes.start(club, b.id, undefined, at('21:05'));
    await expect(outcomes.end(otherClub, b.id, at('22:10'))).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });
  it('en una cancha que arranca sola, "Terminó" vale sin "Empezó" y guarda la hora del turno', async () => {
    const auto = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Sola', sportCode: 'futbol5', slotMinutes: 60, autoStart: true });
    const { b, at } = await booking({ courtId: auto.id });
    await expect(outcomes.end(club, b.id, at('20:59'))).rejects.toMatchObject({ response: { code: 'NOT_STARTED' } });
    const ended = await outcomes.end(club, b.id, at('21:40'));
    expect({ startedAt: ended.startedAt, endedAt: ended.endedAt }).toEqual({
      startedAt: at('21:00'),
      endedAt: at('21:40'),
    });
  });

  it('en una cancha que arranca sola, sacar el "Terminó" deja marcar "no vino"', async () => {
    const auto = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Sola 3', sportCode: 'futbol5', slotMinutes: 60, autoStart: true });
    const { b, at } = await booking({ courtId: auto.id });
    await outcomes.end(club, b.id, at('21:20'));
    await outcomes.unstart(club, b.id);
    expect((await outcomes.markNoShow(club, b.id, at('21:25'))).status).toBe('no_show');
  });

  it('si otro encargado marca la hora de inicio mientras se toca "Terminó", se respeta esa hora', async () => {
    const auto = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Sola 4', sportCode: 'futbol5', slotMinutes: 60, autoStart: true });
    const { b, at } = await booking({ courtId: auto.id });
    const stale = await ds.getRepository(Booking).findOneByOrFail({ id: b.id });
    await outcomes.start(club, b.id, at('21:10'), at('21:15'));
    const spy = jest
      .spyOn(outcomes as unknown as { find: () => Promise<Booking> }, 'find')
      .mockResolvedValueOnce(stale);
    try {
      const ended = await outcomes.end(club, b.id, at('21:40'));
      expect({ startedAt: ended.startedAt, endedAt: ended.endedAt }).toEqual({
        startedAt: at('21:10'),
        endedAt: at('21:40'),
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('que la cancha arranque sola no cuenta como "vino": se puede marcar "no vino"', async () => {
    const auto = await ds
      .getRepository(Court)
      .save({ clubId: club.id, name: 'Sola 2', sportCode: 'futbol5', slotMinutes: 60, autoStart: true });
    const { b, at } = await booking({ courtId: auto.id });
    expect((await outcomes.markNoShow(club, b.id, at('21:20'))).status).toBe('no_show');
  });

  it('si otro encargado deshace "Empezó" mientras se marca "Terminó", no queda un "Terminó" sin "Empezó"', async () => {
    const { b, at } = await booking();
    await outcomes.start(club, b.id, undefined, at('21:05'));
    const stale = await ds.getRepository(Booking).findOneByOrFail({ id: b.id });
    await outcomes.unstart(club, b.id);
    // La lectura de end() ve todavía "Empezó" (la agenda de otro celular estaba vieja).
    const spy = jest
      .spyOn(outcomes as unknown as { find: () => Promise<Booking> }, 'find')
      .mockResolvedValueOnce(stale);
    try {
      await expect(outcomes.end(club, b.id, at('22:10'))).rejects.toMatchObject({ response: { code: 'NOT_STARTED' } });
    } finally {
      spy.mockRestore();
    }
    expect((await ds.getRepository(Booking).findOneByOrFail({ id: b.id })).endedAt).toBeNull();
  });

  it('"Terminó" no vale en un turno de hace más de 7 días ni en uno cancelado, y "Empezó" no se corrige después del fin', async () => {
    const { b, at } = await booking();
    await outcomes.start(club, b.id, undefined, at('21:05'));
    await expect(outcomes.end(club, b.id, new Date(at('22:00').getTime() + 8 * 24 * 3600_000))).rejects.toMatchObject({
      response: { code: 'TOO_OLD' },
    });
    await outcomes.end(club, b.id, at('21:30'));
    await expect(outcomes.start(club, b.id, at('21:40'), at('21:45'))).rejects.toMatchObject({
      response: { code: 'INVALID_STARTED_AT' },
    });
    await ds
      .getRepository(Booking)
      .update({ id: b.id }, { status: 'cancelled', cancelledAt: new Date(), cancelledBy: 'club' });
    await expect(outcomes.end(club, b.id, at('21:50'))).rejects.toMatchObject({ response: { code: 'NOT_ACTIVE' } });
  });
});
