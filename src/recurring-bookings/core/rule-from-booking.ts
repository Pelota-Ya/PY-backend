import {
  instantToLocalDate,
  instantToLocalMinute,
  localDayOfWeek,
  localToInstant,
} from '@/availability/core/local-time';
import type { RecurringRule } from '../occurrences';

type Slot = { startsAt: Date; endsAt: Date };

/**
 * El turno fijo que corresponde a una reserva: mismo día de la semana, hora y duración (en la hora del club), desde
 * el día de esa reserva y sin fecha de fin. Una reserva de las 00:30 del miércoles es un turno fijo de los miércoles.
 * La duración se cuenta en minutos locales, igual que las fechas del turno fijo (`occurrencesBetween`).
 */
export function ruleFromBooking(b: Slot, tz: string): RecurringRule {
  const date = instantToLocalDate(b.startsAt, tz);
  const startMinute = instantToLocalMinute(b.startsAt, tz);
  const endsNextDay = instantToLocalDate(b.endsAt, tz) > date;
  return {
    dayOfWeek: localDayOfWeek(date, tz),
    startMinute,
    durationMinutes: instantToLocalMinute(b.endsAt, tz) + (endsNextDay ? 1440 : 0) - startMinute,
    startsOn: date,
    endsOn: null,
  };
}

/** Si la reserva cae exactamente en una fecha del turno fijo (mismo día, hora y duración, desde que empieza). */
export function isOccurrenceOf(rule: RecurringRule, b: Slot, tz: string): boolean {
  const date = instantToLocalDate(b.startsAt, tz);
  if (date < rule.startsOn || (rule.endsOn && date > rule.endsOn)) return false;
  if (localDayOfWeek(date, tz) !== rule.dayOfWeek) return false;
  return (
    b.startsAt.getTime() === localToInstant(date, rule.startMinute, tz).getTime() &&
    b.endsAt.getTime() === localToInstant(date, rule.startMinute + rule.durationMinutes, tz).getTime()
  );
}
