import { addLocalDays } from '@/availability/core/local-time';
import { computeStats, quietSlots, type StatsBookingInput, type StatsSlotInput } from '../core/stats';

const TZ = 'America/Argentina/Buenos_Aires';
const C1 = 'c1';
const C2 = 'c2';
const courts = [
  { id: C1, name: 'Cancha 1', sportCode: 'futbol5' },
  { id: C2, name: 'Cancha 2', sportCode: 'futbol5' },
];
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00-03:00`);
/** Turno de 60 min de la jornada `date`; `next` = madrugada del día siguiente (franja nocturna). */
const slot = (courtId: string, date: string, hhmm: string, next = false): StatsSlotInput => {
  const startsAt = at(next ? addLocalDays(date, 1) : date, hhmm);
  return { courtId, date, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) };
};
/** Jornadas de 06:00 a 06:00 del día siguiente (como una franja que cierra de madrugada). */
const journeysOf = (from: string, days: number) =>
  Array.from({ length: days }, (_, i) => {
    const date = addLocalDays(from, i);
    return { date, from: at(date, '06:00'), to: at(addLocalDays(date, 1), '06:00') };
  });
const booking = (over: Partial<StatsBookingInput> & { date: string; time: string }): StatsBookingInput => {
  const startsAt = at(over.date, over.time);
  return {
    courtId: C1,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 3_600_000),
    price: 38000,
    status: 'confirmed',
    kind: 'booking',
    source: 'web',
    recurringBookingId: null,
    customerId: 'cus-1',
    customerName: 'Martín Gómez',
    ...over,
  };
};
// Martes 1/12 y miércoles 2/12 de 2026: dos canchas con turnos de 20 y 21.
const range = { from: '2026-12-01', to: '2026-12-02' };
const journeys = journeysOf(range.from, 2);
const slots = ['2026-12-01', '2026-12-02'].flatMap((d) =>
  [C1, C2].flatMap((c) => [slot(c, d, '20:00'), slot(c, d, '21:00')]),
);
const run = (bookings: StatsBookingInput[], extra: Partial<Parameters<typeof computeStats>[0]> = {}) =>
  computeStats({ range, timezone: TZ, journeys, courts, slots, bookings, ...extra });

describe('computeStats', () => {
  it('ocupación: turnos ofrecidos con una reserva vendida encima', () => {
    const s = run([
      booking({ date: '2026-12-01', time: '20:00' }),
      booking({ date: '2026-12-01', time: '21:00', source: 'manual' }),
      booking({ date: '2026-12-02', time: '20:00', status: 'cancelled' }),
    ]);
    expect(s.openSlots).toBe(8);
    expect(s.bookedSlots).toBe(2);
    expect(s.occupancy).toBe(0.25);
    expect(s.courts.find((c) => c.id === C1)).toMatchObject({ openSlots: 4, bookedSlots: 2, occupancy: 0.5 });
  });

  it('un turno de 90 min que pisa dos turnos de 60 ocupa los dos', () => {
    const b = booking({ date: '2026-12-01', time: '20:30' });
    const s = run([{ ...b, endsAt: new Date(b.startsAt.getTime() + 90 * 60_000) }]);
    expect(s.bookedSlots).toBe(2);
  });

  it('los turnos tapados por un bloqueo no cuentan como ofrecidos', () => {
    const s = run([booking({ date: '2026-12-02', time: '20:00', kind: 'block', source: 'manual', price: null })]);
    expect(s.openSlots).toBe(7);
    expect(s.bookings).toBe(0);
  });

  it('un bloqueo de varios días que empezó antes del rango tapa los turnos del rango', () => {
    const torneo = booking({ date: '2026-11-28', time: '08:00', kind: 'block', source: 'manual', price: null });
    const s = run([{ ...torneo, endsAt: at('2026-12-01', '23:00') }]);
    expect(s.openSlots).toBe(6); // los 2 de la cancha 1 del martes, tapados
  });

  it('un bloqueo cancelado no saca turnos', () => {
    const s = run([booking({ date: '2026-12-02', time: '20:00', kind: 'block', status: 'cancelled', price: null })]);
    expect(s.openSlots).toBe(8);
  });

  it('ingresos: confirmadas y completadas; el faltazo va a plata perdida y ocupa el turno', () => {
    const s = run([
      booking({ date: '2026-12-01', time: '20:00', status: 'completed', price: 30000 }),
      booking({ date: '2026-12-01', time: '21:00', status: 'no_show', customerName: 'Lucas' }),
      booking({ date: '2026-12-02', time: '21:00', status: 'pending_approval' }),
    ]);
    expect(s.income).toBe(30000);
    expect(s.lostIncome).toBe(38000);
    expect(s.noShows).toBe(1);
    expect(s.bookedSlots).toBe(2);
    expect(s.bookings).toBe(2);
    expect(s.noShowCustomers).toEqual([{ customerId: 'cus-1', name: 'Lucas', count: 1 }]);
  });

  it('faltazos por cliente: dos con el mismo nombre son dos personas', () => {
    const s = run([
      booking({ date: '2026-12-01', time: '20:00', status: 'no_show', customerId: 'a', customerName: 'Juan Pérez' }),
      booking({ date: '2026-12-01', time: '21:00', status: 'no_show', customerId: 'b', customerName: 'Juan Pérez' }),
      booking({ date: '2026-12-02', time: '20:00', status: 'no_show', customerId: 'a', customerName: 'Juan Pérez' }),
    ]);
    expect(s.noShowCustomers).toEqual([
      { customerId: 'a', name: 'Juan Pérez', count: 2 },
      { customerId: 'b', name: 'Juan Pérez', count: 1 },
    ]);
  });

  it('cuenta por origen y deja afuera las reservas fuera de las jornadas del rango', () => {
    const s = run([
      booking({ date: '2026-12-01', time: '20:00', source: 'web' }),
      booking({ date: '2026-12-01', time: '21:00', source: 'recurring' }),
      booking({ date: '2026-12-02', time: '20:00', source: 'manual', courtId: C2 }),
      booking({ date: '2026-12-03', time: '20:00', source: 'manual' }),
    ]);
    expect(s.bySource).toEqual({ web: 1, manual: 1, recurring: 1 });
    expect(s.weeks).toEqual([{ from: '2026-12-01', to: '2026-12-02', web: 1, manual: 1, recurring: 1 }]);
  });

  it('una fecha de turno fijo cuenta como fijo aunque haya entrado por la web o a mano', () => {
    // Al aprobar el pedido de la web, la reserva pasa a ser la primera fecha del turno fijo pero guarda su origen.
    const s = run([
      booking({ date: '2026-12-01', time: '20:00', source: 'web', recurringBookingId: 'rule-1' }),
      booking({ date: '2026-12-02', time: '20:00', source: 'manual', recurringBookingId: 'rule-2' }),
      booking({ date: '2026-12-02', time: '21:00', source: 'web' }),
    ]);
    expect(s.bySource).toEqual({ web: 1, manual: 0, recurring: 2 });
    expect(s.weeks).toEqual([{ from: '2026-12-01', to: '2026-12-02', web: 1, manual: 0, recurring: 2 }]);
    expect(s.heatmap.find((c) => c.hour === 20)).toMatchObject({ web: 0, manual: 0, recurring: 1 });
  });

  it('franja que cruza la medianoche: la madrugada es de la jornada anterior (hora 24) y su plata también', () => {
    // El rango termina el miércoles 2: el turno del jueves 3 a las 00:30 es de la jornada del miércoles.
    const late = slot(C1, '2026-12-02', '00:30', true);
    const s = run([booking({ date: '2026-12-03', time: '00:30' })], { slots: [...slots, late] });
    expect(s.bookings).toBe(1);
    expect(s.income).toBe(38000);
    expect(s.heatmap.find((c) => c.hour === 24)).toMatchObject({ dayOfWeek: 3, openSlots: 1, bookedSlots: 1 });
    expect(s.heatmap.some((c) => c.dayOfWeek === 4)).toBe(false);
  });

  it('mapa de calor por día y hora de la jornada', () => {
    const s = run([booking({ date: '2026-12-01', time: '21:00' })]);
    const tue21 = s.heatmap.find((c) => c.dayOfWeek === 2 && c.hour === 21);
    expect(tue21).toMatchObject({ openSlots: 2, bookedSlots: 1, occupancy: 0.5, income: 38000, web: 1 });
  });

  it('semanas de 7 jornadas desde el inicio; la última puede ser más corta', () => {
    const s = computeStats({
      range: { from: '2026-11-01', to: '2026-11-30' },
      timezone: TZ,
      journeys: journeysOf('2026-11-01', 30),
      courts,
      slots: [],
      bookings: [],
    });
    expect(s.weeks.map((w) => [w.from, w.to])).toEqual([
      ['2026-11-01', '2026-11-07'],
      ['2026-11-08', '2026-11-14'],
      ['2026-11-15', '2026-11-21'],
      ['2026-11-22', '2026-11-28'],
      ['2026-11-29', '2026-11-30'],
    ]);
  });

  it('horarios más pedidos: ignora horas con poca muestra', () => {
    // Una cancha abre a las 8 solo el martes: 1 turno vendido de 1 sería "100%".
    const s = run([booking({ date: '2026-12-01', time: '08:00' }), booking({ date: '2026-12-01', time: '21:00' })], {
      slots: [...slots, slot(C1, '2026-12-01', '08:00')],
    });
    expect(s.topSlots[0]).toEqual({ dayOfWeek: 2, hour: 21, occupancy: 0.5 });
    expect(s.topSlots.some((t) => t.hour === 8)).toBe(false);
  });

  it('horarios más pedidos: nunca uno sin reservas', () => {
    const s = run([booking({ date: '2026-12-01', time: '21:00' })]);
    expect(s.topSlots).toEqual([{ dayOfWeek: 2, hour: 21, occupancy: 0.5 }]);
  });

  it('sin datos: todo en cero, sin dividir por cero', () => {
    const s = computeStats({ range, timezone: TZ, journeys, courts: [], slots: [], bookings: [] });
    expect(s).toMatchObject({ occupancy: 0, income: 0, bookings: 0, heatmap: [], topSlots: [] });
  });
});

describe('quietSlots', () => {
  it('las horas menos vendidas primero, aunque no tengan ninguna reserva', () => {
    // Martes 20 y 21: 1 de 2 vendido a las 21. Miércoles: nada a ninguna hora.
    const s = run([booking({ date: '2026-12-01', time: '21:00' })]);
    expect(quietSlots(s.heatmap)).toEqual([
      { dayOfWeek: 2, hour: 20, occupancy: 0 },
      { dayOfWeek: 3, hour: 20, occupancy: 0 },
      { dayOfWeek: 3, hour: 21, occupancy: 0 },
    ]);
  });

  it('ignora horas con poca muestra', () => {
    // A las 8 del martes abre una sola cancha: no es "la hora más floja", es una hora casi cerrada.
    const s = run([booking({ date: '2026-12-01', time: '20:00' })], {
      slots: [...slots, slot(C1, '2026-12-01', '08:00')],
    });
    expect(quietSlots(s.heatmap, 10).some((t) => t.hour === 8)).toBe(false);
  });

  it('sin datos: vacío', () => {
    expect(quietSlots([])).toEqual([]);
  });
});
