import { byLost, type CancellationRow, summarizeCancellations } from '../core/cancellations';

const row = (over: Partial<CancellationRow> = {}): CancellationRow => ({
  id: 'c1',
  name: 'Club',
  slug: 'club',
  lifecycle: 'active',
  cancellationHours: 3,
  taken: 40,
  byCustomer: 4,
  byClub: 3,
  bySystem: 1,
  late: 2,
  played: 27,
  noShows: 3,
  lostIncome: 90000,
  repeatNoShowCustomers: 1,
  blockedCustomers: 0,
  ...over,
});

describe('summarizeCancellations', () => {
  it('cancelados sobre tomados y faltazos sobre faltazos + jugados', () => {
    expect(summarizeCancellations(row())).toMatchObject({ cancelled: 8, cancelledShare: 0.2, noShowShare: 0.1 });
  });

  it('sin turnos: 0, sin dividir por cero', () => {
    const s = summarizeCancellations(
      row({ taken: 0, byCustomer: 0, byClub: 0, bySystem: 0, played: 0, noShows: 0, late: 0 }),
    );
    expect(s).toMatchObject({ cancelled: 0, cancelledShare: 0, noShowShare: 0 });
  });
});

describe('byLost', () => {
  it('primero el que más turnos perdió, después por nombre', () => {
    const a = summarizeCancellations(row({ id: 'a', name: 'B', noShows: 0 }));
    const b = summarizeCancellations(row({ id: 'b', name: 'A' }));
    const c = summarizeCancellations(row({ id: 'c', name: 'C' }));
    expect([a, c, b].sort(byLost).map((x) => x.id)).toEqual(['b', 'c', 'a']);
  });
});
