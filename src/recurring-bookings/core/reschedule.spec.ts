import { localToInstant } from '@/availability/core/local-time';
import type { RecurringRule } from '../occurrences';
import { nextSchedule, planReschedule, scheduleChanged, type Schedule } from './reschedule';

const TZ = 'America/Argentina/Buenos_Aires';
const h = (hours: number) => hours * 60;
// 2026-12-08 es martes.
const TUESDAY = '2026-12-08';
const current: Schedule = {
  courtId: 'c1',
  dayOfWeek: 2,
  startMinute: h(21),
  durationMinutes: 60,
  weeksOfMonth: [1, 2, 3, 4, 5],
};
const rule = (s: Partial<Schedule>): RecurringRule => ({
  ...current,
  ...s,
  startsOn: '2026-11-03',
  endsOn: null,
});
const row = (id: string, date: string, minute: number) => ({
  id,
  occurrenceDate: date,
  startsAt: localToInstant(date, minute, TZ),
  endsAt: localToInstant(date, minute + 60, TZ),
  occurrenceMoved: false,
  skipped: false,
});

describe('nextSchedule / scheduleChanged', () => {
  it('sin cambios de horario, queda igual y no cuenta como cambio', () => {
    const next = nextSchedule(current, {});
    expect(next).toEqual(current);
    expect(scheduleChanged(current, next)).toBe(false);
  });

  it('mandar los mismos valores tampoco cuenta como cambio', () => {
    expect(scheduleChanged(current, nextSchedule(current, { dayOfWeek: 2, startMinute: h(21) }))).toBe(false);
  });

  it('las semanas se guardan ordenadas y sin repetir: el mismo conjunto en otro orden no es un cambio', () => {
    const next = nextSchedule(current, { weeksOfMonth: [5, 3, 1, 4, 2, 2] });
    expect(next.weeksOfMonth).toEqual([1, 2, 3, 4, 5]);
    expect(scheduleChanged(current, next)).toBe(false);
  });

  it.each([
    ['día', { dayOfWeek: 4 }],
    ['hora', { startMinute: h(22) }],
    ['duración', { durationMinutes: 90 }],
    ['cancha', { courtId: 'c2' }],
    ['semanas del mes', { weeksOfMonth: [1, 2] }],
  ])('cambiar la %s es un cambio de horario', (_, patch) => {
    const next = nextSchedule(current, patch);
    expect(next).toMatchObject(patch);
    expect(scheduleChanged(current, next)).toBe(true);
  });
});

describe('planReschedule', () => {
  const rows = [row('a', TUESDAY, h(21)), row('b', '2026-12-15', h(21)), row('c', '2027-06-01', h(21))];

  it('de martes 21:00 a jueves 22:00: ninguna fecha vieja sirve, se dan de baja todas', () => {
    const plan = planReschedule(rows, rule({ dayOfWeek: 4, startMinute: h(22) }), TZ);
    expect(plan.keep).toEqual([]);
    expect(plan.drop.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('cambiar solo la cancha conserva las fechas (incluso las lejanas) con su mismo horario', () => {
    const plan = planReschedule(rows, rule({ courtId: 'c2' }), TZ);
    expect(plan.drop).toEqual([]);
    expect(plan.keep.map((k) => k.row.id)).toEqual(['a', 'b', 'c']);
    expect(plan.keep[0].endsAt).toEqual(localToInstant(TUESDAY, h(22), TZ));
  });

  it('alargar a 90 minutos conserva las fechas y les corre el final', () => {
    const plan = planReschedule(rows, rule({ durationMinutes: 90 }), TZ);
    expect(plan.keep[1].endsAt).toEqual(localToInstant('2026-12-15', h(22) + 30, TZ));
  });

  it('correr la hora media hora da de baja las fechas agendadas viejas', () => {
    const plan = planReschedule(rows, rule({ startMinute: h(21) + 30 }), TZ);
    expect(plan.keep).toEqual([]);
  });

  it('correr la hora conserva las salteadas de ese mismo día, con el horario nuevo', () => {
    const skipped = { ...row('s', '2026-12-15', h(21)), skipped: true };
    const plan = planReschedule([...rows, skipped], rule({ startMinute: h(21) + 30 }), TZ);
    expect(plan.keep).toEqual([
      {
        row: skipped,
        startsAt: localToInstant('2026-12-15', h(21) + 30, TZ),
        endsAt: localToInstant('2026-12-15', h(22) + 30, TZ),
      },
    ]);
    expect(plan.drop.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('una fecha movida a mano queda como está, aunque cambie la hora o el día del turno fijo', () => {
    const moved = { ...row('m', '2026-12-15', h(22)), occurrenceMoved: true };
    for (const patch of [{ startMinute: h(20) }, { dayOfWeek: 4 }]) {
      const plan = planReschedule([moved], rule(patch), TZ);
      expect(plan).toEqual({ keep: [], drop: [], moved: [moved] });
    }
  });

  it('cambiar el día no arrastra las salteadas (eran de otro día)', () => {
    const skipped = { ...row('s', '2026-12-15', h(21)), skipped: true };
    const plan = planReschedule([skipped], rule({ dayOfWeek: 4 }), TZ);
    expect(plan.drop).toEqual([skipped]);
  });

  it('un turno que pasa la medianoche conserva su fecha y termina al día siguiente', () => {
    const late = [row('n', TUESDAY, h(23))];
    const plan = planReschedule(late, rule({ startMinute: h(23), durationMinutes: 120 }), TZ);
    expect(plan.keep[0].endsAt).toEqual(localToInstant('2026-12-09', h(1), TZ));
  });

  it('pasar a 1º y 2º martes conserva esas fechas y da de baja las demás', () => {
    // 8/12 es el 2º martes; 15/12 el 3º; 1/6/2027 el 1º.
    const plan = planReschedule(rows, rule({ weeksOfMonth: [1, 2] }), TZ);
    expect(plan.keep.map((k) => k.row.id)).toEqual(['a', 'c']);
    expect(plan.drop.map((r) => r.id)).toEqual(['b']);
  });

  it('una fecha después del fin del turno fijo no se conserva', () => {
    const plan = planReschedule(rows, { ...rule({ courtId: 'c2' }), endsOn: '2026-12-31' }, TZ);
    expect(plan.drop.map((r) => r.id)).toEqual(['c']);
  });
});
