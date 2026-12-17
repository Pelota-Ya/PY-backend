import { addLocalDays, daysBetween } from '@/availability/core/local-time';

/** Días locales del club YYYY-MM-DD; `periodTo` no se incluye. Se comparan como texto: el formato ordena bien. */
export interface PaymentPeriod {
  periodFrom: string;
  periodTo: string;
}

export type BillingState = 'none' | 'trial' | 'active' | 'overdue';

export interface BillingStatus {
  state: BillingState;
  /** Último día cubierto, o null si nunca se cargó prueba ni pagos. */
  dueOn: string | null;
  /** De hoy a `dueOn`: 0 = vence hoy, negativo = vencido hace N días. */
  daysLeft: number | null;
}

type Interval = { from: string; to: string; trial: boolean };

/** La prueba no tiene inicio guardado: cubre todo hasta su último día. */
const SINCE_ALWAYS = '0000-01-01';

/**
 * Suma meses; si el día no existe en el mes de destino, queda el último (31/01 → 28/02).
 * shortcut: un período que arranca el 29–31 se corre a días más chicos y no vuelve. Si molesta, anclar al día del primer pago.
 */
export function addLocalMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

function intervals(trialEndsOn: string | null, payments: PaymentPeriod[]): Interval[] {
  const list = payments.map((p) => ({ from: p.periodFrom, to: p.periodTo, trial: false }));
  if (trialEndsOn) list.push({ from: SINCE_ALWAYS, to: addLocalDays(trialEndsOn, 1), trial: true });
  return list;
}

/** Hasta dónde llega la cobertura sin cortes desde `day` (excluido). Devuelve `day` si ese día no está cubierto. */
function coveredFrom(list: Interval[], day: string): string {
  let end = day;
  let next: Interval | undefined;
  while ((next = list.find((i) => i.from <= end && end < i.to))) end = next.to;
  return end;
}

/**
 * El mes que cubre un pago nuevo: el primer día sin cubrir (así un pago tarde no gana días), o el día del pago si no hay nada.
 * `voided` son los pagos anulados: no cubren, pero marcan desde cuándo se cobra (si no, anular el primero deja un hueco que nadie llena).
 */
export function nextPeriod(
  trialEndsOn: string | null,
  payments: PaymentPeriod[],
  paidOn: string,
  voided: PaymentPeriod[] = [],
): PaymentPeriod {
  const list = intervals(trialEndsOn, payments);
  const starts = [...list.map((i) => i.from), ...voided.map((p) => p.periodFrom)].sort();
  const from = starts.length ? coveredFrom(list, starts[0]) : paidOn;
  return { periodFrom: from, periodTo: addLocalMonths(from, 1) };
}

export function billingStatus(trialEndsOn: string | null, payments: PaymentPeriod[], today: string): BillingStatus {
  const list = intervals(trialEndsOn, payments);
  if (!list.length) return { state: 'none', dueOn: null, daysLeft: null };

  const end = coveredFrom(list, today);
  if (end === today) {
    const lastEnd = list
      .map((i) => i.to)
      .filter((to) => to <= today)
      .sort()
      .at(-1);
    // Solo hay meses pagados más adelante (no debería pasar): cuenta como vencido desde ayer.
    const dueOn = addLocalDays(lastEnd ?? today, -1);
    return { state: 'overdue', dueOn, daysLeft: daysBetween(today, dueOn) };
  }
  const paidToday = list.some((i) => !i.trial && i.from <= today && today < i.to);
  const dueOn = addLocalDays(end, -1);
  return { state: paidToday ? 'active' : 'trial', dueOn, daysLeft: daysBetween(today, dueOn) };
}
