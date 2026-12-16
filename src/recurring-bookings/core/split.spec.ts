import { localToInstant } from '@/availability/core/local-time';
import { EVERY_WEEK, type RecurringRule } from '../occurrences';
import { planEdit } from './split';

const TZ = 'America/Argentina/Buenos_Aires';
// 2026-12-15 es martes; el turno fijo es los lunes 21:00 (próxima fecha: 21/12).
const TODAY = '2026-12-15';
const NOW = localToInstant(TODAY, 600, TZ);
const current: RecurringRule = {
  dayOfWeek: 1,
  startMinute: 1260,
  durationMinutes: 60,
  weeksOfMonth: EVERY_WEEK,
  startsOn: '2026-03-02',
  endsOn: '2027-06-30',
};
const to = (patch: Partial<RecurringRule>) => ({ ...current, courtId: 'c1', ...patch });
const plan = (patch: Partial<RecurringRule>, fromDate?: string, rule = current) =>
  planEdit(rule, to(patch), fromDate, TODAY, NOW, TZ);

describe('planEdit', () => {
  it('sin fecha, o desde hoy o antes, se edita en el lugar', () => {
    for (const from of [undefined, TODAY, '2026-12-01'])
      expect(plan({ startMinute: 1320 }, from)).toEqual({ rule: { ...current, startMinute: 1320 }, closeOn: null });
  });

  it('desde la próxima fecha, se edita en el lugar', () => {
    expect(plan({ startMinute: 1320 }, '2026-12-21')).toEqual({
      rule: { ...current, startMinute: 1320 },
      closeOn: null,
    });
  });

  it('desde la próxima fecha pero a un día que cae antes: no agenda nada antes de la fecha elegida', () => {
    // Pasar los lunes a los viernes "desde el lunes 21/12": el viernes 18/12 no le toca.
    expect(plan({ dayOfWeek: 5 }, '2026-12-21')).toEqual({
      rule: { ...current, dayOfWeek: 5, startsOn: '2026-12-21' },
      closeOn: null,
    });
  });

  it('desde más adelante, parte el turno fijo: el viejo termina el día anterior y el nuevo conserva el fin', () => {
    expect(plan({ startMinute: 1320 }, '2027-01-04')).toEqual({
      rule: { ...current, startMinute: 1320, startsOn: '2027-01-04' },
      closeOn: '2027-01-03',
    });
  });

  it('si el turno fijo todavía no empezó, no se parte', () => {
    const future = { ...current, startsOn: '2027-02-01' };
    expect(plan({ startMinute: 1320 }, '2027-01-04', future).closeOn).toBeNull();
    expect(plan({ startMinute: 1320 }, '2027-01-04', future).rule.startsOn).toBe('2027-02-01');
  });
});
