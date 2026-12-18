import { defaultPlayers, turnPayment } from './turn-payment';

const paid = (amount: number, players: number, voided = false) => ({
  amount,
  players,
  voidedAt: voided ? new Date() : null,
});

describe('turnPayment', () => {
  it('sin pagos debe todo y reparte entre todos', () => {
    const t = turnPayment(38000, 10, []);
    expect(t).toMatchObject({ status: 'unpaid', paidAmount: 0, paidPlayers: 0, dueAmount: 38000, playersLeft: 10 });
    expect(t.amounts[0]).toBe(3800);
    expect(t.amounts[6]).toBe(26600);
    expect(t.amounts[9]).toBe(38000);
  });

  it('con una parte queda a medias y los anulados no suman', () => {
    expect(turnPayment(38000, 10, [paid(11400, 3), paid(15200, 4, true)])).toMatchObject({
      status: 'partial',
      paidAmount: 11400,
      paidPlayers: 3,
      dueAmount: 26600,
      playersLeft: 7,
    });
    expect(turnPayment(38000, 10, [paid(38000, 10, true)]).status).toBe('unpaid');
  });

  it('redondea para arriba a $100 y el último pago cierra exacto', () => {
    // 25.000 / 14 = 1.785,7 → $1.800 cada uno; el último completa.
    const { amounts } = turnPayment(25000, 14, []);
    expect(amounts[0]).toBe(1800);
    expect(amounts[12]).toBe(23400);
    expect(amounts[13]).toBe(25000);
    expect(turnPayment(25000, 14, [paid(23400, 13)]).amounts).toEqual([1600]);
  });

  it('de a uno, siempre cierra justo y nunca se pasa', () => {
    for (const [price, players] of [
      [100, 22],
      [25050, 14],
      [24000, 4],
      [1, 4],
    ]) {
      const list: ReturnType<typeof paid>[] = [];
      while (turnPayment(price, players, list).status !== 'paid') {
        list.push(paid(turnPayment(price, players, list).amounts[0], 1));
      }
      expect(list.reduce((s, p) => s + p.amount, 0)).toBe(price);
      expect(list.length).toBeLessThanOrEqual(players);
    }
  });

  it('si dieron de más queda pagado, y si pagaron todos pero falta plata sigue a medias', () => {
    expect(turnPayment(38000, 10, [paid(40000, 10)])).toMatchObject({
      status: 'paid',
      paidAmount: 40000,
      dueAmount: 0,
      playersLeft: 0,
      amounts: [],
    });
    expect(turnPayment(38000, 10, [paid(36000, 12)])).toMatchObject({
      status: 'partial',
      paidPlayers: 10,
      playersLeft: 1,
      amounts: [2000],
    });
  });

  it('cuántos juegan según el deporte', () => {
    expect(['futbol5', 'futbol7', 'futbol11', 'padel', 'tenis', 'otro'].map(defaultPlayers)).toEqual([
      10, 14, 22, 4, 4, 10,
    ]);
  });
});
