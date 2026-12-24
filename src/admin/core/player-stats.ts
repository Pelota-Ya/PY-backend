/** Últimos 4 números: alcanza para distinguir a dos personas con el mismo nombre sin listar celulares completos. */
export const phoneEnding = (phoneE164: string) => phoneE164.slice(-4);

export const PLAYER_SORTS = ['bookings', 'cancelled', 'noShows', 'recent'] as const;
export type PlayerSort = (typeof PLAYER_SORTS)[number];

/** Turnos de una persona. `total` = played + upcoming + noShows + cancelled. */
export interface PlayerCounts {
  total: number;
  /** Jugados, incluidos los confirmados que ya empezaron. */
  played: number;
  upcoming: number;
  noShows: number;
  cancelled: number;
  /** De los cancelados, los que canceló el jugador (el resto, el club o el sistema). */
  cancelledByPlayer: number;
}
