import type { ClubLifecycle } from '@/clubs/club.entity';

/** Una fila por club, tal como sale de la base. */
export interface CancellationRow {
  id: string;
  name: string;
  slug: string;
  lifecycle: ClubLifecycle;
  cancellationHours: number;
  /** Turnos tomados que ya empezaron: confirmados, jugados, faltazos y cancelados (sin los pendientes que vencieron). */
  taken: number;
  byCustomer: number;
  byClub: number;
  bySystem: number;
  /** Cancelados con menos anticipación que la política del club (por el jugador o por el club). */
  late: number;
  /** Jugados: confirmados o jugados que ya empezaron, más los "vino" de canchas borradas. */
  played: number;
  noShows: number;
  lostIncome: number;
  /** Clientes con tantos faltazos en el período como para quedar frenados (STRIKES_TO_BLOCK). */
  repeatNoShowCustomers: number;
  /** Clientes que el club bloqueó a mano (hoy). */
  blockedCustomers: number;
}

export interface ClubCancellations extends CancellationRow {
  cancelled: number;
  /** Cancelados sobre turnos tomados, de 0 a 1. */
  cancelledShare: number;
  /** Faltazos sobre faltazos + jugados, de 0 a 1. */
  noShowShare: number;
}

const ratio = (a: number, b: number) => (b ? a / b : 0);

/** Resumen de un club. Función pura: recibe la fila de la base. */
export function summarizeCancellations(row: CancellationRow): ClubCancellations {
  const cancelled = row.byCustomer + row.byClub + row.bySystem;
  return {
    ...row,
    cancelled,
    cancelledShare: ratio(cancelled, row.taken),
    noShowShare: ratio(row.noShows, row.noShows + row.played),
  };
}

/** Primero los que más turnos perdieron (cancelados + faltazos); a igual cantidad, por nombre. */
export function byLost(a: ClubCancellations, b: ClubCancellations): number {
  return b.cancelled + b.noShows - (a.cancelled + a.noShows) || a.name.localeCompare(b.name);
}
