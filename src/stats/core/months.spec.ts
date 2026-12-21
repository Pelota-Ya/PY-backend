import { fillMonths, lastMonths, type MonthRevenue, planShare, previousMonth } from './months';

const m = (month: string, income: number): MonthRevenue => ({ month, income, webIncome: 0, bookings: 1, unpriced: 0 });

describe('meses de plata', () => {
  it('mes anterior, también en enero', () => {
    expect(previousMonth('2026-12')).toBe('2026-11');
    expect(previousMonth('2026-01')).toBe('2025-12');
  });

  it('los últimos 6 meses, del más viejo al actual, cruzando el año', () => {
    expect(lastMonths('2026-03-15')).toEqual(['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03']);
  });

  it('rellena los meses sin turnos con ceros, en orden', () => {
    const filled = fillMonths([m('2026-12', 500), m('2026-10', 100)], ['2026-10', '2026-11', '2026-12']);
    expect(filled.map((x) => [x.month, x.income])).toEqual([
      ['2026-10', 100],
      ['2026-11', 0],
      ['2026-12', 500],
    ]);
  });

  it('el plan sobre el último mes completo, no el actual', () => {
    expect(planShare([m('2026-11', 1_000_000), m('2026-12', 10_000)], 25_000)).toBe(0.025);
    expect(planShare([m('2026-11', 0), m('2026-12', 10_000)], 25_000)).toBeNull();
    expect(planShare([m('2026-11', 1_000_000), m('2026-12', 0)], null)).toBeNull();
  });
});
