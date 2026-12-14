import { EVERY_WEEK, occurrencesBetween, type RecurringRule, weekOfMonth } from './occurrences';

const TZ = 'America/Argentina/Buenos_Aires';
// Martes a las 21:00, 60 min. El 1/12/2026 es martes.
const rule: RecurringRule = {
  dayOfWeek: 2,
  startMinute: 21 * 60,
  durationMinutes: 60,
  weeksOfMonth: EVERY_WEEK,
  startsOn: '2026-11-01',
  endsOn: null,
};
// Lunes. Diciembre 2026 tiene 4 lunes (7, 14, 21, 28); marzo 2027 tiene 5 (1, 8, 15, 22, 29).
const monday: RecurringRule = { ...rule, dayOfWeek: 1, startsOn: '2026-12-01' };
const dates = (r: RecurringRule, from: string, days: number) =>
  occurrencesBetween(r, from, days, TZ).map((o) => o.date);

describe('occurrencesBetween', () => {
  it('genera los martes de las próximas 4 semanas', () => {
    expect(occurrencesBetween(rule, '2026-11-30', 28, TZ).map((o) => o.date)).toEqual([
      '2026-12-01',
      '2026-12-08',
      '2026-12-15',
      '2026-12-22',
    ]);
  });

  it('las 21:00 de Argentina son las 00:00 UTC del día siguiente', () => {
    const [first] = occurrencesBetween(rule, '2026-11-30', 7, TZ);
    expect(first.startsAt.toISOString()).toBe('2026-12-02T00:00:00.000Z');
    expect(first.endsAt.toISOString()).toBe('2026-12-02T01:00:00.000Z');
  });

  it('no genera antes de startsOn ni después de endsOn', () => {
    const limited = { ...rule, startsOn: '2026-12-05', endsOn: '2026-12-16' };
    expect(occurrencesBetween(limited, '2026-11-30', 28, TZ).map((o) => o.date)).toEqual(['2026-12-08', '2026-12-15']);
  });

  it('weekOfMonth: del 1 al 7 es la 1ª, del 29 al 31 la 5ª', () => {
    expect(['2026-12-01', '2026-12-07', '2026-12-08', '2026-12-28', '2026-12-29'].map(weekOfMonth)).toEqual([
      1, 1, 2, 4, 5,
    ]);
  });

  it('1º y 2º lunes de cada mes', () => {
    const r = { ...monday, weeksOfMonth: [1, 2] };
    expect(dates(r, '2026-12-01', 70)).toEqual([
      '2026-12-07',
      '2026-12-14',
      '2027-01-04',
      '2027-01-11',
      '2027-02-01',
      '2027-02-08',
    ]);
  });

  it('el 5º lunes solo aparece en los meses que lo tienen', () => {
    const r = { ...monday, weeksOfMonth: [5] };
    expect(dates(r, '2026-12-01', 120)).toEqual(['2027-03-29']);
  });

  it('todas las semanas marcadas = todos los lunes, incluido el 5º', () => {
    expect(dates(monday, '2027-03-01', 31)).toEqual([
      '2027-03-01',
      '2027-03-08',
      '2027-03-15',
      '2027-03-22',
      '2027-03-29',
    ]);
  });
});
