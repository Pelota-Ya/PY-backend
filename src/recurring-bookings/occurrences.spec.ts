import { occurrencesBetween, type RecurringRule } from './occurrences';

const TZ = 'America/Argentina/Buenos_Aires';
// Martes a las 21:00, 60 min. El 1/12/2026 es martes.
const rule: RecurringRule = {
  dayOfWeek: 2,
  startMinute: 21 * 60,
  durationMinutes: 60,
  startsOn: '2026-11-01',
  endsOn: null,
};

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
});
