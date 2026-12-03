import { expandSchedule, groupSchedule, overlappingDay, type ScheduleBlock } from './schedule';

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
