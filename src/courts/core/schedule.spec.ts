import { expandSchedule, fitsSchedule, groupSchedule, overlappingDay, type ScheduleBlock } from './schedule';

const h = (hours: number) => hours * 60;
const block = (days: number[], from: number, to: number, price = 30000): ScheduleBlock => ({
  days,
  startMinute: h(from),
  endMinute: h(to),
  price,
});
const overlap = (...blocks: ScheduleBlock[]) => overlappingDay(expandSchedule(blocks));

describe('horarios de una cancha', () => {
  it('lo que se carga es lo que se vuelve a ver al editar', () => {
    const blocks = [block([1, 2, 3, 4, 5], 9, 18), block([1, 2, 3, 4, 5], 18, 1, 38000)];
    expect(expandSchedule(blocks)).toHaveLength(10);
    expect(groupSchedule(expandSchedule(blocks))).toEqual(blocks);
  });

  it('franjas pegadas no se pisan (9 a 18 y 18 a 1)', () => {
    expect(overlap(block([1], 9, 18), block([1], 18, 1))).toBeNull();
  });

  it('dos franjas del mismo día que se pisan', () => {
    expect(overlap(block([1], 9, 19), block([1], 18, 23))).toBe(1);
  });

  it('la madrugada de una franja se pisa con la mañana del día siguiente', () => {
    expect(overlap(block([1], 20, 10), block([2], 9, 18))).toBe(2);
  });

  it('también entre sábado a la noche y domingo a la mañana', () => {
    expect(overlap(block([6], 20, 10), block([0], 9, 18))).toBe(0);
    expect(overlap(block([6], 20, 2), block([0], 9, 18))).toBeNull();
  });

  it('todos los días igual, con una sola franja, es válido', () => {
    expect(overlap(block([0, 1, 2, 3, 4, 5, 6], 9, 24))).toBeNull();
  });

  it('dos franjas idénticas en el mismo día se pisan', () => {
    expect(overlap(block([3], 9, 18), block([3], 9, 18, 20000))).toBe(3);
  });
});

describe('fitsSchedule: un turno entra entero en el horario', () => {
  const lunAVie18a01 = expandSchedule([block([1, 2, 3, 4, 5], 18, 1)]);
  const fits = (rules: ReturnType<typeof expandSchedule>, day: number, from: number, minutes: number) =>
    fitsSchedule(rules, day, Math.round(from * 60), minutes);

  it('dentro de la franja', () => {
    expect(fits(lunAVie18a01, 1, 21, 60)).toBe(true);
  });

  it('después de medianoche, en la parte que cruza al día siguiente', () => {
    // martes 00:00 pertenece a la franja del lunes 18 a 01
    expect(fits(lunAVie18a01, 2, 0, 60)).toBe(true);
    expect(fits(lunAVie18a01, 1, 23.5, 90)).toBe(true);
  });

  it('se pasa del cierre', () => {
    expect(fits(lunAVie18a01, 1, 0.5, 60)).toBe(false); // lunes 00:30: el domingo no abre
    expect(fits(lunAVie18a01, 2, 0.5, 60)).toBe(false); // termina 01:30, cierra 01:00
  });

  it('antes de abrir y en un día cerrado', () => {
    expect(fits(lunAVie18a01, 1, 17, 60)).toBe(false);
    expect(fits(lunAVie18a01, 6, 20, 60)).toBe(false);
  });

  it('un turno que ocupa dos franjas pegadas con distinto precio entra', () => {
    const rules = expandSchedule([block([1], 18, 20, 30000), block([1], 20, 24, 38000)]);
    expect(fits(rules, 1, 19.5, 90)).toBe(true);
  });

  it('del sábado a la noche al domingo de madrugada', () => {
    const rules = expandSchedule([block([6], 20, 2)]);
    expect(fits(rules, 0, 1, 60)).toBe(true);
    expect(fits(rules, 6, 23, 120)).toBe(true);
    expect(fits(rules, 0, 1.5, 60)).toBe(false);
  });

  it('sin horarios, nada entra', () => {
    expect(fits([], 1, 20, 60)).toBe(false);
  });
});
