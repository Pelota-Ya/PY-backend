export type TurnPaymentStatus = 'unpaid' | 'partial' | 'paid';

/** Cuántos juegan normalmente. El encargado lo puede cambiar en cada turno (`bookings.players`). */
const DEFAULT_PLAYERS: Record<string, number> = {
  futbol5: 10,
  futbol7: 14,
  futbol11: 22,
  padel: 4,
  tenis: 4,
  voley: 12,
  handball: 14,
  basquet: 10,
};
export const defaultPlayers = (sportCode: string) => DEFAULT_PLAYERS[sportCode] ?? 10;

/** La parte de cada uno se redondea para arriba a esto: nadie paga $3.633. */
const SHARE_STEP = 100;

interface Paid {
  amount: number;
  players: number;
  voidedAt: Date | null;
}

/** Cómo viene el cobro de un turno: se calcula siempre desde los pagos que no están anulados. */
export function turnPayment(price: number, players: number, payments: Paid[]) {
  const valid = payments.filter((p) => !p.voidedAt);
  const paidAmount = valid.reduce((sum, p) => sum + p.amount, 0);
  const paidPlayers = Math.min(
    players,
    valid.reduce((sum, p) => sum + p.players, 0),
  );
  const dueAmount = Math.max(0, price - paidAmount);
  // Si ya pagaron todos pero falta plata (alguien dio de menos), lo que falta es de uno.
  const playersLeft = dueAmount === 0 ? 0 : Math.max(1, players - paidPlayers);
  const status: TurnPaymentStatus = dueAmount === 0 ? 'paid' : paidAmount === 0 ? 'unpaid' : 'partial';
  return {
    status,
    paidAmount,
    paidPlayers,
    dueAmount,
    playersLeft,
    /** Cuánto pagan 1, 2… `playersLeft` jugadores. El último completa justo lo que falta. */
    amounts: Array.from({ length: playersLeft }, (_, i) => amountFor(i + 1, dueAmount, playersLeft)),
  };
}

function amountFor(players: number, dueAmount: number, playersLeft: number) {
  if (players === playersLeft) return dueAmount;
  const share = Math.ceil(dueAmount / playersLeft / SHARE_STEP) * SHARE_STEP;
  return Math.min(dueAmount, players * share);
}
