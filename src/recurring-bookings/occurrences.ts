import { addLocalDays, localDayOfWeek, localToInstant } from '@/availability/core/local-time';

export interface RecurringRule {
  dayOfWeek: number;
  startMinute: number;
  durationMinutes: number;
  startsOn: string;
  endsOn: string | null;
}

export interface Occurrence {
  date: string;
  startsAt: Date;
  endsAt: Date;
}

/** Fechas en que corresponde un turno fijo, desde `fromDate` (incluida) durante `days` días. Pura. */
export function occurrencesBetween(rule: RecurringRule, fromDate: string, days: number, tz: string): Occurrence[] {
  const out: Occurrence[] = [];
  for (let i = 0; i < days; i++) {
    const date = addLocalDays(fromDate, i);
    if (date < rule.startsOn || (rule.endsOn && date > rule.endsOn)) continue;
    if (localDayOfWeek(date, tz) !== rule.dayOfWeek) continue;
    out.push({
      date,
      startsAt: localToInstant(date, rule.startMinute, tz),
      endsAt: localToInstant(date, rule.startMinute + rule.durationMinutes, tz),
    });
  }
  return out;
}
