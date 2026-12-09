/**
 * Niveles de confianza de un número de teléfono en un club (freno al acaparamiento de turnos).
 * Funciones puras: reciben el historial ya cargado y devuelven el nivel. Sin I/O, fáciles de testear.
 *
 * - new:     nunca jugó en el club (o volvió a cero después de un "no vino").
 * - known:   jugó un turno y no tuvo "no vino" después.
 * - trusted: el club lo marcó de confianza. Sin tope.
 * - blocked: el club lo bloqueó, o acumuló 2 "no vino" en 90 días. No reserva por la web.
 */
export type CustomerTier = 'new' | 'known' | 'trusted' | 'blocked';

export const STRIKE_WINDOW_DAYS = 90;
export const STRIKES_TO_BLOCK = 2;
/**
 * Un turno WEB jugado cuenta para pasar a "conocido" recién cuando venció el plazo para marcar "no vino" (7 días).
 * Si no, un número inventado sube de nivel solo porque el encargado no marcó nada. Los turnos que carga el club
 * (manual / turno fijo) cuentan en el momento: el club ya conoce a esa persona.
 */
export const WEB_ATTENDANCE_CONFIRM_DAYS = 7;

export interface NoShow {
  /** Inicio del turno al que no vino. La ventana de 90 días se mide con esto. */
  startsAt: Date;
  /** Cuándo lo marcó el club. El reseteo (desbloquear) compara con esto. null en datos viejos → se usa startsAt. */
  markedAt: Date | null;
}

export interface TrustHistory {
  trustOverride: 'trusted' | 'blocked' | null;
  /** Los "no vino" marcados antes de esta fecha no cuentan. */
  strikesClearedAt: Date | null;
  noShows: NoShow[];
  /** Inicio del último turno jugado que ya cuenta como asistencia (ver WEB_ATTENDANCE_CONFIRM_DAYS), o null. */
  lastAttendedStart: Date | null;
}

export interface TierLimits {
  maxActiveBookingsNew: number;
  maxActiveBookingsKnown: number;
}

/** "No vino" que todavía cuentan: turnos de los últimos 90 días, marcados después del último reseteo del club. */
export function activeStrikes(h: TrustHistory, now: Date): NoShow[] {
  const windowStart = now.getTime() - STRIKE_WINDOW_DAYS * 24 * 3600_000;
  const cleared = h.strikesClearedAt?.getTime() ?? -Infinity;
  return h.noShows.filter((n) => n.startsAt.getTime() > windowStart && (n.markedAt ?? n.startsAt).getTime() > cleared);
}

export function customerTier(h: TrustHistory, now: Date): CustomerTier {
  if (h.trustOverride === 'blocked') return 'blocked';
  if (h.trustOverride === 'trusted') return 'trusted';

  const strikes = activeStrikes(h, now);
  if (strikes.length >= STRIKES_TO_BLOCK) return 'blocked';
  if (!h.lastAttendedStart) return 'new';

  // Un "no vino" lo devuelve a nuevo hasta que vuelva a jugar un turno.
  const lastStrike = Math.max(...strikes.map((n) => n.startsAt.getTime()), -Infinity);
  return h.lastAttendedStart.getTime() > lastStrike ? 'known' : 'new';
}

/** Cuántas reservas web activas puede tener. null = sin tope. 0 = no puede reservar. */
export function activeLimitFor(tier: CustomerTier, club: TierLimits): number | null {
  switch (tier) {
    case 'blocked':
      return 0;
    case 'trusted':
      return null;
    case 'known':
      return club.maxActiveBookingsKnown;
    case 'new':
      return club.maxActiveBookingsNew;
  }
}
