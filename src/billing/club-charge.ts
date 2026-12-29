import { localToInstant } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import type { ClubFeeAdjustment } from './club-fee-adjustment.entity';
import type { ClubFeeHistory } from './club-fee-history.entity';
import type { ClubPayment } from './club-payment.entity';
import { addLocalMonths, nextPeriod } from './core/billing';
import { calculateCharge, type PastFee } from './core/charge';
import type { ClubFee } from './core/fee';

/** Lo que hay que cobrarle a un club por su próximo mes sin pagar. */
export interface Charge {
  /** Primer día de ese mes (YYYY-MM-DD), o null si el club no tiene prueba ni pagos (los anulados cuentan). */
  periodFrom: string | null;
  /** El monto a cobrar: el ajustado a mano, o si no el calculado. */
  amount: number;
  /** La cuota más alta del mes anterior a `periodFrom`. */
  calculated: number;
  /** De qué cuota anterior sale `calculated`, o null si es la de hoy. */
  peak: PastFee | null;
  adjustment: { amount: number; reason: string } | null;
}

/** `payments` incluye los anulados: marcan desde cuándo se cobra. */
export function chargeOf(
  club: Club,
  fee: ClubFee,
  payments: ClubPayment[],
  history: ClubFeeHistory[],
  adjustments: ClubFeeAdjustment[],
  today: string,
  now: Date,
): Charge {
  const started = club.trialEndsOn !== null || payments.length > 0;
  const paid = payments.filter((p) => !p.voidedAt);
  const { periodFrom: start } = nextPeriod(
    club.trialEndsOn,
    paid,
    today,
    payments.filter((p) => p.voidedAt),
  );
  // El mes pagado que termina ahí, si hay: restar un mes no siempre da su inicio (31/01 → 28/02 → 28/01) y se pisaría
  // con el cobro anterior.
  const previousStart = paid.find((p) => p.periodTo === start)?.periodFrom ?? addLocalMonths(start, -1);
  const window = {
    from: localToInstant(previousStart, 0, club.timezone),
    // Sin prueba ni pagos no hay vencimiento: cuenta el último mes hasta ahora.
    to: started ? localToInstant(start, 0, club.timezone) : now,
  };
  const { calculated, peak } = calculateCharge(history, fee, window);
  const periodFrom = started ? start : null;
  const adjusted = adjustments.find((a) => a.periodFrom === periodFrom);
  return {
    periodFrom,
    amount: adjusted?.amount ?? calculated,
    calculated,
    peak: peak && { fee: peak.fee, until: peak.until },
    adjustment: adjusted ? { amount: adjusted.amount, reason: adjusted.reason } : null,
  };
}
