import { rangePrice } from './range-price';

const at = (hhmm: string) => new Date(`2026-12-03T${hhmm}:00Z`);
// Franja de 30.000 hasta las 18 y de 38.000 desde las 18; cerrada desde las 23.
const priceAt = (d: Date) => (d.getUTCHours() >= 23 ? null : d.getUTCHours() >= 18 ? 38000 : 30000);

describe('rangePrice', () => {
  it('un turno del largo de la cancha cuesta lo de su franja', () => {
    expect(rangePrice(at('19:00'), at('20:00'), 60, priceAt)).toBe(38000);
  });

  it('uno del doble de largo cuesta dos turnos', () => {
    expect(rangePrice(at('19:00'), at('21:00'), 60, priceAt)).toBe(76000);
  });

  it('si cruza de franja, cada tramo paga la suya', () => {
    expect(rangePrice(at('17:00'), at('19:00'), 60, priceAt)).toBe(68000);
  });

  it('un tramo incompleto paga la parte proporcional', () => {
    expect(rangePrice(at('19:00'), at('20:30'), 60, priceAt)).toBe(57000);
    expect(rangePrice(at('19:00'), at('19:45'), 90, priceAt)).toBe(19000);
  });

  it('si una parte cae fuera de horario, null', () => {
    expect(rangePrice(at('22:00'), at('23:30'), 60, priceAt)).toBeNull();
  });
});
