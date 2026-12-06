import { HttpStatus } from '@nestjs/common';
import { ApiError } from '@/common/api-error';
import { fitsSchedule, type ScheduleRule } from '@/courts/core/schedule';
import type { RecurringRule } from './occurrences';

/**
 * Un turno fijo tiene que caer entero dentro del horario de la cancha, sin huecos en el medio (las franjas son
 * semanales, así que alcanza con mirarlo una vez). Lo usan el alta del panel y la aprobación de un pedido web.
 */
export function assertFitsSchedule(priceRules: ScheduleRule[], rule: RecurringRule) {
  if (!fitsSchedule(priceRules, rule.dayOfWeek, rule.startMinute, rule.durationMinutes)) {
    throw new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'OUTSIDE_HOURS',
      'La cancha está cerrada en ese horario. Revisá el día, la hora y la duración.',
    );
  }
}
