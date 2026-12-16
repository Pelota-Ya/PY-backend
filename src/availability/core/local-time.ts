import { TZDate } from '@date-fns/tz';
import { format } from 'date-fns';

export const MINUTES_PER_DAY = 1440;

/** Instante real (UTC) de "fecha local YYYY-MM-DD + minutos desde las 00:00" en la zona del club. Admite minutos >= 1440 (día siguiente). */
export function localToInstant(date: string, minuteOfDay: number, tz: string): Date {
  const [y, m, d] = parseDate(date);
  return new Date(new TZDate(y, m - 1, d, 0, minuteOfDay, tz).getTime());
}

/** Día de la semana (0 = domingo) de una fecha local. */
export function localDayOfWeek(date: string, tz: string): number {
  const [y, m, d] = parseDate(date);
  return new TZDate(y, m - 1, d, 12, 0, tz).getDay();
}

/** Fecha local YYYY-MM-DD de un instante en la zona del club. */
export function instantToLocalDate(instant: Date, tz: string): string {
  return format(new TZDate(instant.getTime(), tz), 'yyyy-MM-dd');
}

/** Minutos desde las 00:00 locales de un instante. */
export function instantToLocalMinute(instant: Date, tz: string): number {
  const t = new TZDate(instant.getTime(), tz);
  return t.getHours() * 60 + t.getMinutes();
}

/** Suma días a una fecha local YYYY-MM-DD. */
export function addLocalDays(date: string, days: number): string {
  const [y, m, d] = parseDate(date);
  // Solo UTC: no depende de la zona horaria del servidor.
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Días de `from` a `to` (fechas locales YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * Minutos después de la medianoche hasta los que llega la jornada de un día (franjas que cruzan las 00:00).
 * Ej.: franja 18:00–01:00 → 60. Sin franjas nocturnas → 0.
 */
export function carryOverMinutes(
  rules: { dayOfWeek: number; startMinute: number; endMinute: number }[],
  dayOfWeek: number,
): number {
  return rules
    .filter((r) => r.dayOfWeek === dayOfWeek && r.endMinute <= r.startMinute)
    .reduce((max, r) => Math.max(max, r.endMinute), 0);
}

export function isValidLocalDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = parseDate(date);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

function parseDate(date: string): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
}
