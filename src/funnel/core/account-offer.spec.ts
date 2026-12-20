import { fillWeeks, mondayOf } from './account-offer';

describe('oferta de cuenta por semana', () => {
  it('la semana empieza el lunes', () => {
    expect(mondayOf('2026-12-20')).toBe('2026-12-14'); // domingo
    expect(mondayOf('2026-12-14')).toBe('2026-12-14'); // lunes
    expect(mondayOf('2026-12-16')).toBe('2026-12-14');
    expect(mondayOf('2027-01-01')).toBe('2026-12-28'); // cruza el año
  });

  it('da las últimas semanas en orden, con cero donde no hubo visitas', () => {
    const weeks = fillWeeks([{ week: '2026-12-07', views: 5, tapped: 2, ready: 1 }], '2026-12-20', 3);
    expect(weeks).toEqual([
      { week: '2026-11-30', views: 0, tapped: 0, ready: 0 },
      { week: '2026-12-07', views: 5, tapped: 2, ready: 1 },
      { week: '2026-12-14', views: 0, tapped: 0, ready: 0 },
    ]);
  });

  it('ignora semanas fuera del rango pedido', () => {
    const weeks = fillWeeks([{ week: '2026-01-05', views: 9, tapped: 9, ready: 9 }], '2026-12-20', 2);
    expect(weeks.every((w) => w.views === 0)).toBe(true);
  });
});
