import { type DemandCellRow, topCells } from './demand';

const row = (over: Partial<DemandCellRow>): DemandCellRow => ({
  clubId: 'c1',
  kind: 'taken',
  wantedDay: 4,
  wantedHour: 21,
  visits: 1,
  ...over,
});

describe('topCells', () => {
  it('solo el club y el tipo pedidos, de más a menos visitas', () => {
    const rows = [
      row({ visits: 2 }),
      row({ wantedHour: 20, visits: 5 }),
      row({ kind: 'wanted', visits: 9 }),
      row({ clubId: 'c2', visits: 7 }),
    ];
    expect(topCells(rows, 'c1', 'taken')).toEqual([
      { dayOfWeek: 4, hour: 20, visits: 5 },
      { dayOfWeek: 4, hour: 21, visits: 2 },
    ]);
  });

  it('empates: por día y hora, siempre igual', () => {
    const rows = [
      row({ wantedDay: 5, wantedHour: 20 }),
      row({ wantedDay: 2, wantedHour: 21 }),
      row({ wantedDay: 2, wantedHour: 19 }),
    ];
    expect(topCells(rows, 'c1', 'taken').map((c) => `${c.dayOfWeek}-${c.hour}`)).toEqual(['2-19', '2-21', '5-20']);
  });

  it('días llenos sin hora, y un tope', () => {
    const rows = [0, 1, 2, 3, 4, 5, 6].map((d) => row({ kind: 'full', wantedDay: d, wantedHour: null, visits: d }));
    const top = topCells(rows, 'c1', 'full', 3);
    expect(top).toEqual([
      { dayOfWeek: 6, hour: null, visits: 6 },
      { dayOfWeek: 5, hour: null, visits: 5 },
      { dayOfWeek: 4, hour: null, visits: 4 },
    ]);
  });
});
