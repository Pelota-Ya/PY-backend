import { type ApprovalRow, byUrgency, summarizeApprovals } from '../core/approvals';

const row = (over: Partial<ApprovalRow> = {}): ApprovalRow => ({
  id: 'c1',
  name: 'Club',
  slug: 'club',
  lifecycle: 'pilot',
  approved: 8,
  expired: 2,
  lostIncome: 60000,
  medianMinutes: 42.4,
  pending: 0,
  nextPendingStartsAt: null,
  ...over,
});

describe('summarizeApprovals', () => {
  it('proporción de vencidas sobre aprobadas + vencidas, y mediana redondeada', () => {
    expect(summarizeApprovals(row())).toMatchObject({
      expiredShare: 0.2,
      medianMinutesToApprove: 42,
      needsAttention: true,
    });
  });

  it('una sola vencida no alcanza para la alerta, aunque sea el 100%', () => {
    expect(summarizeApprovals(row({ approved: 0, expired: 1 })).needsAttention).toBe(false);
  });

  it('muchas vencidas pero pocas en proporción: no alerta', () => {
    expect(summarizeApprovals(row({ approved: 40, expired: 3 })).needsAttention).toBe(false);
  });

  it('sin aprobadas ni vencidas: 0, sin dividir por cero; sin aprobadas, sin mediana', () => {
    expect(summarizeApprovals(row({ approved: 0, expired: 0, medianMinutes: null }))).toMatchObject({
      expiredShare: 0,
      medianMinutesToApprove: null,
      needsAttention: false,
    });
  });

  it('la pendiente vence 2 h antes del turno', () => {
    const s = summarizeApprovals(row({ pending: 1, nextPendingStartsAt: new Date('2026-12-20T00:00:00.000Z') }));
    expect(s.nextDeadline).toBe('2026-12-19T22:00:00.000Z');
  });
});

describe('byUrgency', () => {
  it('primero los que hay que llamar, después los que tienen pendientes', () => {
    const calm = summarizeApprovals(row({ id: 'a', name: 'A', expired: 0 }));
    const waiting = summarizeApprovals(row({ id: 'b', name: 'B', expired: 0, pending: 2 }));
    const alert = summarizeApprovals(row({ id: 'c', name: 'C' }));
    expect([calm, waiting, alert].sort(byUrgency).map((c) => c.id)).toEqual(['c', 'b', 'a']);
  });
});
