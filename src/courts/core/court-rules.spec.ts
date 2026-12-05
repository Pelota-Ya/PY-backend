import { ApiError } from '@/common/api-error';
import { outsideSchedule, scheduleRules } from './court-rules';
import { expandSchedule } from './schedule';

const TZ = 'America/Argentina/Buenos_Aires';
const h = (hours: number) => hours * 60;
// Lunes a viernes de 18 a 01.
const rules = expandSchedule([{ days: [1, 2, 3, 4, 5], startMinute: h(18), endMinute: h(1), price: 38000 }]);
/** Turno en hora de Buenos Aires (UTC-3). */
const at = (local: string, minutes = 60) => {
  const startsAt = new Date(`${local}:00-03:00`);
  return { startsAt, endsAt: new Date(startsAt.getTime() + minutes * 60_000) };
};

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof ApiError) return (e.getResponse() as { code: string }).code;
    throw e;
  }
}

describe('scheduleRules', () => {
  it('expande los días', () => {
    expect(scheduleRules([{ days: [1, 2], startMinute: h(9), endMinute: h(18), price: 1 }], 60)).toHaveLength(2);
  });

  it('rechaza horarios que se pisan, vacíos o más cortos que un turno', () => {
    const block = (from: number, to: number) => ({ days: [1], startMinute: h(from), endMinute: h(to), price: 1 });
    expect(codeOf(() => scheduleRules([block(18, 22), block(21, 23)], 60))).toBe('SCHEDULE_OVERLAP');
    expect(codeOf(() => scheduleRules([block(18, 18)], 60))).toBe('BAD_SCHEDULE');
    expect(codeOf(() => scheduleRules([block(18, 19)], 90))).toBe('BAD_SCHEDULE');
  });
});

describe('outsideSchedule', () => {
  // 2026-12-07 es lunes.
  it('cuenta en hora del club, con medianoche', () => {
    const bookings = [
      at('2026-12-07T21:00'), // adentro
      at('2026-12-08T00:00'), // martes 00:00, cubierto por la franja del lunes: adentro
      at('2026-12-08T00:30'), // termina 01:30: afuera
      at('2026-12-07T17:00'), // antes de abrir: afuera
      at('2026-12-12T20:00'), // sábado: afuera
    ];
    expect(outsideSchedule(rules, TZ, bookings, []).bookings).toBe(3);
  });

  it('turnos fijos por día y hora', () => {
    const recurring = [
      { dayOfWeek: 2, startMinute: h(21), durationMinutes: 60 }, // martes 21: adentro
      { dayOfWeek: 6, startMinute: h(21), durationMinutes: 60 }, // sábado: afuera
    ];
    expect(outsideSchedule(rules, TZ, [], recurring)).toEqual({ bookings: 0, recurring: 1 });
  });

  it('con el horario anterior, cuenta solo los que quedan afuera por el cambio', () => {
    // Todos los días de 9 a 22, y se achica a 9 a 21.
    const before = expandSchedule([{ days: [0, 1, 2, 3, 4, 5, 6], startMinute: h(9), endMinute: h(22), price: 1 }]);
    const after = expandSchedule([{ days: [0, 1, 2, 3, 4, 5, 6], startMinute: h(9), endMinute: h(21), price: 1 }]);
    const bookings = [
      at('2026-12-07T21:00'), // entraba y ya no: cuenta
      at('2026-12-07T22:00'), // ya estaba afuera antes del cambio: no es culpa de este cambio
    ];
    const recurring = [{ dayOfWeek: 0, startMinute: h(22), durationMinutes: 60 }]; // también ya estaba afuera
    expect(outsideSchedule(after, TZ, bookings, recurring, before)).toEqual({ bookings: 1, recurring: 0 });
    // Cambiar solo el precio no deja a nadie afuera, aunque haya turnos viejos fuera de horario.
    expect(outsideSchedule(before, TZ, bookings, recurring, before)).toEqual({ bookings: 0, recurring: 0 });
  });
});
