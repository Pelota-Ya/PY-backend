import type { ClubFee } from './fee';

/** Una cuota que rigió hasta `until`. Desde cuándo: el `until` de la anterior. */
export interface PastFee {
  fee: ClubFee;
  until: Date;
}

export interface CalculatedCharge {
  calculated: number;
  /** La cuota anterior que se cobra y hasta cuándo rigió, o null si se cobra la de hoy. */
  peak: PastFee | null;
}

/** Un precio con un cero de más corregido en el día no llega a cobrarse. */
const MIN_HELD_MS = 24 * 60 * 60 * 1000;

/**
 * Lo que se le cobra a un club: la cuota más alta que rigió entre `from` y `to` (el mes anterior al que se cobra).
 * Así, borrar una cancha o bajar un precio justo antes de pagar recién baja la cuota del mes siguiente.
 */
export function calculateCharge(
  history: PastFee[],
  current: ClubFee,
  { from, to }: { from: Date; to: Date },
): CalculatedCharge {
  const past = [...history].sort((a, b) => a.until.getTime() - b.until.getTime());
  const spans = [...past, null].map((p, i) => ({
    past: p,
    monthly: (p?.fee ?? current).monthly,
    start: i ? past[i - 1].until.getTime() : -Infinity,
    end: p ? p.until.getTime() : Infinity,
  }));

  const inMonth = spans.filter((s) => s.start < to.getTime() && s.end > from.getTime());
  // Se suma todo el tiempo con ese monto o uno mayor: bajar el precio un rato por día no esconde una cuota que sí rigió.
  const held = (monthly: number) =>
    inMonth.filter((s) => s.monthly >= monthly).reduce((ms, s) => ms + s.end - Math.max(s.start, from.getTime()), 0) >=
    MIN_HELD_MS;

  const top = inMonth
    .filter((s) => held(s.monthly))
    // Con dos iguales gana la más nueva: si es la de hoy, no hay nada que explicar.
    .reduce<(typeof spans)[number] | null>((max, s) => (max && max.monthly > s.monthly ? max : s), null);

  // Todavía no tenía canchas con precio en ese mes: se cobra lo que tiene hoy, no cero.
  if (!top?.monthly) return { calculated: current.monthly, peak: null };
  return { calculated: top.monthly, peak: top.past };
}
