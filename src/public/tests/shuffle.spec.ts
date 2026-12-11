import { shuffle } from '../club-directory.service';

describe('shuffle (orden de la landing)', () => {
  it('no pierde ni repite elementos y no toca el original', () => {
    const items = [1, 2, 3, 4, 5];
    const out = shuffle(items);
    expect([...out].sort()).toEqual(items);
    expect(items).toEqual([1, 2, 3, 4, 5]);
  });

  it('con random fijo da un orden determinado', () => {
    // random() = 0 siempre: cada paso cambia el último con el primero → [2, 3, 4, 1]
    expect(shuffle([1, 2, 3, 4], () => 0)).toEqual([2, 3, 4, 1]);
  });

  it('cada club puede quedar primero', () => {
    const firsts = new Set<number>();
    for (let i = 0; i < 200; i++) firsts.add(shuffle([1, 2, 3])[0]);
    expect(firsts).toEqual(new Set([1, 2, 3]));
  });
});
