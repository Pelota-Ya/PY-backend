import { HttpStatus } from '@nestjs/common';
import { ApiError } from '@/common/api-error';
import { fitsSchedule, type ScheduleRule } from '@/courts/core/schedule';
import { isEveryWeek, occurrencesBetween, type RecurringRule } from './occurrences';

const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/**
 * Un turno fijo tiene que caer entero dentro del horario de la cancha, sin huecos en el medio (las franjas son
 * semanales, así que alcanza con mirarlo una vez). Lo usan el alta del panel y la aprobación de un pedido web.
 */
export function assertFitsSchedule(
  priceRules: ScheduleRule[],
  rule: Pick<RecurringRule, 'dayOfWeek' | 'startMinute' | 'durationMinutes'>,
) {
  if (!fitsSchedule(priceRules, rule.dayOfWeek, rule.startMinute, rule.durationMinutes)) {
    throw new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'OUTSIDE_HOURS',
      'La cancha está cerrada en ese horario. Revisá el día, la hora y la duración.',
    );
  }
}

/**
 * Que al turno fijo le quede alguna fecha desde `from` (ej.: un viernes con fecha de fin el jueves no tiene ninguna).
 * `message` reemplaza el texto del error. Con `now`, la fecha tiene que ser por jugar: la de hoy a una hora que ya pasó no cuenta.
 */
export function assertHasDates(rule: RecurringRule, from: string, tz: string, now?: Date, message?: string) {
  // Todas las semanas: 8 días (si la de hoy ya pasó, la de la semana que viene todavía entra). Algunas semanas del
  // mes: un año, porque un 5º lunes puede estar a varios meses.
  const days = isEveryWeek(rule.weeksOfMonth) ? 8 : 372;
  const dates = occurrencesBetween(rule, from, days, tz).filter((o) => !now || o.startsAt > now);
  if (dates.length === 0) {
    const which = isEveryWeek(rule.weeksOfMonth)
      ? `ningún ${DAYS[rule.dayOfWeek]}`
      : 'ninguna fecha de este turno fijo';
    throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'NO_DATES', message ?? `No hay ${which} entre esas fechas.`);
  }
}
