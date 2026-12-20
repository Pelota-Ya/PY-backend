import { fillWeeks, firstWeekOf, mondayOf } from './weeks';

describe('semanas', () => {
  it('la semana empieza el lunes', () => {
    expect(mondayOf('2026-12-20')).toBe('2026-12-14'); // domingo
    expect(mondayOf('2026-12-14')).toBe('2026-12-14'); // lunes
    expect(mondayOf('2026-12-16')).toBe('2026-12-14');
    expect(mondayOf('2027-01-01')).toBe('2026-12-28'); // cruza el año
  });

  it('la primera de las últimas semanas', () => {
    expect(firstWeekOf('2026-12-20', 1)).toBe('2026-12-14');
    expect(firstWeekOf('2026-12-20', 12)).toBe('2026-09-28');
  });

  it('da las últimas semanas en orden, con el valor vacío donde no hubo nada', () => {
    const weeks = fillWeeks([{ week: '2026-12-07', n: 5 }], '2026-12-20', 3, { n: 0 });
    expect(weeks).toEqual([
      { week: '2026-11-30', n: 0 },
      { week: '2026-12-07', n: 5 },
      { week: '2026-12-14', n: 0 },
    ]);
  });

  it('ignora semanas fuera del rango pedido', () => {
    expect(fillWeeks([{ week: '2026-01-05', n: 9 }], '2026-12-20', 2, { n: 0 }).every((w) => w.n === 0)).toBe(true);
  });
});
