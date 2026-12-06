import { instantToLocalDate, instantToLocalMinute, localDayOfWeek } from '@/availability/core/local-time';
import type { RecurringRule } from '../occurrences';

/**
 * El turno fijo que corresponde a una reserva: mismo día de la semana, hora y duración (en la hora del club), desde
 * el día de esa reserva y sin fecha de fin. Una reserva de las 00:30 del miércoles es un turno fijo de los miércoles.
 */
export function ruleFromBooking(b: { startsAt: Date; endsAt: Date }, tz: string): RecurringRule {
  const date = instantToLocalDate(b.startsAt, tz);
  return {
    dayOfWeek: localDayOfWeek(date, tz),
    startMinute: instantToLocalMinute(b.startsAt, tz),
    durationMinutes: Math.round((b.endsAt.getTime() - b.startsAt.getTime()) / 60_000),
    startsOn: date,
    endsOn: null,
  };
}
