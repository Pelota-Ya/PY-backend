import { HttpStatus } from '@nestjs/common';
import { localDayOfWeek, instantToLocalDate, instantToLocalMinute } from '@/availability/core/local-time';
import { ApiError } from '@/common/api-error';
import {
  expandSchedule,
  fitsSchedule,
  overlappingDay,
  ruleMinutes,
  type ScheduleBlock,
  type ScheduleRule,
} from './schedule';

const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const bad = (code: string, message: string) => new ApiError(HttpStatus.BAD_REQUEST, code, message);

/** Valida los horarios que cargó el club y los pasa a una franja por día. */
export function scheduleRules(schedule: ScheduleBlock[], slotMinutes: number): ScheduleRule[] {
  if (schedule.some((b) => b.startMinute === b.endMinute))
    throw bad('BAD_SCHEDULE', 'Un horario empieza y termina a la misma hora.');
  if (schedule.some((b) => ruleMinutes(b) < slotMinutes))
    throw bad('BAD_SCHEDULE', 'Hay un horario más corto que un turno.');
  const rules = expandSchedule(schedule);
  const day = overlappingDay(rules);
  if (day !== null) throw bad('SCHEDULE_OVERLAP', `Hay dos horarios que se pisan el ${DAYS[day]}.`);
  return rules;
}

export interface UpcomingBooking {
  startsAt: Date;
  endsAt: Date;
}

export interface ActiveRecurring {
  dayOfWeek: number;
  startMinute: number;
  durationMinutes: number;
}

/**
 * Cuántos turnos por jugar y turnos fijos activos no entran enteros en el horario nuevo (hora del club).
 * Con `before`, solo los que entraban en el horario anterior: un turno que ya estaba afuera no lo deja afuera este
 * cambio, y avisarlo cada vez que se toca un precio sería ruido.
 */
export function outsideSchedule(
  rules: ScheduleRule[],
  timezone: string,
  bookings: UpcomingBooking[],
  recurring: ActiveRecurring[],
  before?: ScheduleRule[],
): { bookings: number; recurring: number } {
  const leavesOut = (day: number, start: number, minutes: number) =>
    !fitsSchedule(rules, day, start, minutes) && (!before || fitsSchedule(before, day, start, minutes));
  const bookingOut = (b: UpcomingBooking) =>
    leavesOut(
      localDayOfWeek(instantToLocalDate(b.startsAt, timezone), timezone),
      instantToLocalMinute(b.startsAt, timezone),
      (b.endsAt.getTime() - b.startsAt.getTime()) / 60_000,
    );
  return {
    bookings: bookings.filter(bookingOut).length,
    recurring: recurring.filter((r) => leavesOut(r.dayOfWeek, r.startMinute, r.durationMinutes)).length,
  };
}
