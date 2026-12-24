import { clubFee, type FeeCourt } from './fee';

const courts = (count: number, topPrice: number | null, sportCode: FeeCourt['sportCode'] = 'futbol5'): FeeCourt[] =>
  Array.from({ length: count }, (_, i) => ({ name: `Cancha ${i + 1}`, sportCode, topPrice }));

describe('cuota del club', () => {
  // Los ejemplos del modelo de precios (23/12/2026).
  it.each([
    ['1 cancha de F5', courts(1, 40_000), 40_000, 216_000, 400_000],
    ['2 canchas de F5', courts(2, 40_000), 64_000, 345_000, 640_000],
    ['6 de pádel', courts(6, 24_000, 'padel'), 62_000, 334_000, 620_000],
    ['1 de F5 + 3 de pádel', [...courts(3, 24_000, 'padel'), ...courts(1, 40_000)], 68_000, 367_000, 680_000],
    ['10 canchas', courts(10, 40_000), 136_000, 734_000, 1_360_000],
  ])('%s', (_, list, monthly, semester, annual) =>
    expect(clubFee(list)).toMatchObject({ monthly, semester, annual, activeCourts: list.length }),
  );

  it('ordena de la más cara a la más barata y explica cuánto paga cada una', () => {
    const fee = clubFee([...courts(1, 24_000, 'padel'), ...courts(1, 40_000)]);
    expect(fee.courts.map((c) => [c.sportCode, c.percent, c.amount])).toEqual([
      ['futbol5', 100, 40_000],
      ['padel', 60, 14_400],
    ]);
  });

  it('una cancha sin horarios no paga ni ocupa un lugar en la escala', () => {
    const fee = clubFee([...courts(1, null), ...courts(1, 30_000)]);
    expect(fee).toMatchObject({ monthly: 30_000, activeCourts: 2 });
    expect(fee.courts).toHaveLength(1);
  });

  it('sin canchas, la cuota es cero', () =>
    expect(clubFee([])).toEqual({ monthly: 0, semester: 0, annual: 0, activeCourts: 0, courts: [] }));
});
