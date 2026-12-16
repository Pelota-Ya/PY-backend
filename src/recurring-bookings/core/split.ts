import { addLocalDays, daysBetween } from '@/availability/core/local-time';
import { occurrencesBetween, type RecurringRule } from '../occurrences';
import type { Schedule } from './reschedule';

export interface EditPlan {
  /** Cómo queda el turno fijo con el cambio. */
  rule: RecurringRule;
  /** Último día del horario viejo, si hay que partir el turno fijo en dos. null: se edita en el lugar. */
  closeOn: string | null;
}

/**
 * Desde cuándo rige un cambio. Si antes de `fromDate` al horario viejo le quedan fechas por jugar, el turno fijo se
 * parte: el viejo termina el día anterior y uno nuevo empieza ese día ("esta y las siguientes"). Si no le quedan, se
 * edita en el lugar, sin que el horario nuevo agende nada antes de esa fecha. Pura.
 */
export function planEdit(
  current: RecurringRule,
  schedule: Schedule,
  fromDate: string | undefined,
  today: string,
  now: Date,
  tz: string,
): EditPlan {
  const rule: RecurringRule = {
    dayOfWeek: schedule.dayOfWeek,
    startMinute: schedule.startMinute,
    durationMinutes: schedule.durationMinutes,
    weeksOfMonth: schedule.weeksOfMonth,
    startsOn: current.startsOn,
    endsOn: current.endsOn,
  };
  if (!fromDate || fromDate <= today || fromDate <= current.startsOn) return { rule, closeOn: null };
  const hasDatesBefore = (r: RecurringRule) =>
    occurrencesBetween(r, today, daysBetween(today, fromDate), tz).some((o) => o.startsAt > now);
  if (hasDatesBefore(current)) return { rule: { ...rule, startsOn: fromDate }, closeOn: addLocalDays(fromDate, -1) };
  return { rule: hasDatesBefore(rule) ? { ...rule, startsOn: fromDate } : rule, closeOn: null };
}
