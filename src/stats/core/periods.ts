import { addLocalDays } from '@/availability/core/local-time';

export const STATS_PERIODS = ['last_4_weeks', 'this_month', 'last_month'] as const;
export type StatsPeriod = (typeof STATS_PERIODS)[number];

export interface DateRange {
  /** Fechas locales del club, YYYY-MM-DD, las dos incluidas. */
  from: string;
  to: string;
}

const firstOfMonth = (date: string) => `${date.slice(0, 8)}01`;
const prevMonthFirst = (date: string) => firstOfMonth(addLocalDays(firstOfMonth(date), -1));
const monthEnd = (first: string) => addLocalDays(firstOfMonth(addLocalDays(first, 31)), -1);
const dayOfMonth = (date: string) => Number(date.slice(8));

/**
 * Qué fechas mira el resumen y contra cuáles se compara. `today` es la fecha local del club.
 * - last_4_weeks: los 28 días que terminan hoy, contra los 28 anteriores.
 * - this_month: del 1 a hoy, contra los mismos días del mes anterior (el 2/12 se compara con 1–2/11, no con todo noviembre).
 * - last_month: el mes pasado entero, contra el anterior entero.
 */
export function resolvePeriod(period: StatsPeriod, today: string): { current: DateRange; previous: DateRange } {
  if (period === 'last_4_weeks') {
    const from = addLocalDays(today, -27);
    return { current: { from, to: today }, previous: { from: addLocalDays(from, -28), to: addLocalDays(from, -1) } };
  }
  if (period === 'this_month') {
    const from = firstOfMonth(today);
    const prevFrom = prevMonthFirst(today);
    const prevEnd = monthEnd(prevFrom);
    const prevTo = addLocalDays(prevFrom, dayOfMonth(today) - 1);
    return { current: { from, to: today }, previous: { from: prevFrom, to: prevTo < prevEnd ? prevTo : prevEnd } };
  }
  const from = prevMonthFirst(today);
  const prevFrom = prevMonthFirst(from);
  return { current: { from, to: monthEnd(from) }, previous: { from: prevFrom, to: monthEnd(prevFrom) } };
}

/** Días de un rango, contando los dos extremos. */
export function rangeDays({ from, to }: DateRange): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}
