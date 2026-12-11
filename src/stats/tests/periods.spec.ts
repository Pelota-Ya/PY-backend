import { rangeDays, resolvePeriod } from '../core/periods';

describe('resolvePeriod', () => {
  it('últimas 4 semanas: 28 días hasta hoy contra los 28 anteriores', () => {
    expect(resolvePeriod('last_4_weeks', '2026-12-02')).toEqual({
      current: { from: '2026-11-05', to: '2026-12-02' },
      previous: { from: '2026-10-08', to: '2026-11-04' },
    });
  });

  it('este mes: del 1 a hoy contra los mismos días del mes anterior', () => {
    expect(resolvePeriod('this_month', '2026-12-02')).toEqual({
      current: { from: '2026-12-01', to: '2026-12-02' },
      previous: { from: '2026-11-01', to: '2026-11-02' },
    });
  });

  it('este mes un 31: el mes anterior de 30 días se corta en su último día', () => {
    expect(resolvePeriod('this_month', '2026-12-31').previous).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('este mes en marzo: febrero termina el 28', () => {
    expect(resolvePeriod('this_month', '2027-03-30').previous).toEqual({ from: '2027-02-01', to: '2027-02-28' });
  });

  it('mes pasado: entero, contra el anterior entero (cruza el año)', () => {
    expect(resolvePeriod('last_month', '2027-01-15')).toEqual({
      current: { from: '2026-12-01', to: '2026-12-31' },
      previous: { from: '2026-11-01', to: '2026-11-30' },
    });
  });

  it('rangeDays cuenta los dos extremos', () => {
    expect(rangeDays({ from: '2026-11-01', to: '2026-11-30' })).toBe(30);
    expect(rangeDays({ from: '2026-12-02', to: '2026-12-02' })).toBe(1);
  });
});
