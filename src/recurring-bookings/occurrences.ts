import { addLocalDays, localDayOfWeek, localToInstant } from '@/availability/core/local-time';

/** Todas las semanas del mes: 1º a 5º (el 5º existe solo en algunos meses). Es el valor por defecto. */
export const EVERY_WEEK: number[] = [1, 2, 3, 4, 5];

export interface RecurringRule {
  dayOfWeek: number;
  startMinute: number;
  durationMinutes: number;
  /** Qué vez de ese día en el mes le toca: [1, 2] = el 1º y el 2º lunes. Todas = todas las semanas. */
  weeksOfMonth: number[];
  startsOn: string;
  endsOn: string | null;
}

export interface Occurrence {
  date: string;
  startsAt: Date;
  endsAt: Date;
}

/** Qué vez de su día de la semana es esa fecha en el mes: del 1 al 7 es la 1ª, del 8 al 14 la 2ª… */
export const weekOfMonth = (date: string) => Math.ceil(Number(date.slice(8, 10)) / 7);

export const isEveryWeek = (weeks: number[]) => EVERY_WEEK.every((w) => weeks.includes(w));

/** Ordenadas y sin repetir, para guardar y comparar. */
export const normalizeWeeks = (weeks: number[]) => [...new Set(weeks)].sort((a, b) => a - b);

/** Fechas en que corresponde un turno fijo, desde `fromDate` (incluida) durante `days` días. Pura. */
export function occurrencesBetween(rule: RecurringRule, fromDate: string, days: number, tz: string): Occurrence[] {
  const out: Occurrence[] = [];
  for (let i = 0; i < days; i++) {
    const date = addLocalDays(fromDate, i);
    if (date < rule.startsOn || (rule.endsOn && date > rule.endsOn)) continue;
    if (localDayOfWeek(date, tz) !== rule.dayOfWeek) continue;
    if (!rule.weeksOfMonth.includes(weekOfMonth(date))) continue;
    out.push({
      date,
      startsAt: localToInstant(date, rule.startMinute, tz),
      endsAt: localToInstant(date, rule.startMinute + rule.durationMinutes, tz),
    });
  }
  return out;
}
