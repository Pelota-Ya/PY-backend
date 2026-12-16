import { HttpStatus } from '@nestjs/common';
import { TZDate } from '@date-fns/tz';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import type { EntityManager } from 'typeorm';
import { addLocalDays, instantToLocalDate, isValidLocalDate } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { assertFitsSchedule, assertHasDates } from './assert-fits-schedule';
import { nextSchedule, type Schedule, scheduleChanged } from './core/reschedule';
import { type EditPlan, planEdit } from './core/split';
import type { RecurringRule } from './occurrences';
import { findClashes } from './recurring-clash-finder';
import type { UpdateRecurringBookingDto } from './recurring-bookings.dto';
import { RecurringBooking } from './recurring-booking.entity';
import { badDuration, clashError, courtInactive, notActive, ruleNotFound } from './recurring-errors';
import { MAX_DAYS_AHEAD } from './recurring-occurrence';

export interface PreparedEdit extends EditPlan {
  current: RecurringBooking;
  schedule: Schedule;
  /** Si el cambio toca las fechas (otro horario, otra cancha, otras semanas o desde otra fecha). */
  movesDates: boolean;
}

/** Lo que haría una edición, sin guardar nada. La usan el guardado (con `lock`) y la vista previa. */
export async function prepareEdit(
  em: EntityManager,
  club: Club,
  id: string,
  dto: UpdateRecurringBookingDto,
  now: Date,
  lock = false,
): Promise<PreparedEdit> {
  const tz = club.timezone;
  const today = instantToLocalDate(now, tz);
  if (dto.fromDate) {
    if (!isValidLocalDate(dto.fromDate))
      throw new ApiError(HttpStatus.BAD_REQUEST, 'BAD_DATE', 'La fecha no es válida.');
    if (dto.fromDate > addLocalDays(today, MAX_DAYS_AHEAD))
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'TOO_FAR',
        'El cambio puede empezar hasta dentro de un año. Elegí una fecha más cercana.',
      );
  }
  // Lock de la regla: el job la lee con lock compartido antes de agendar cada fecha y, si cambió, deja de agendar.
  const current = await em.findOne(RecurringBooking, {
    where: { id, clubId: club.id },
    ...(lock && { lock: { mode: 'pessimistic_write' as const } }),
  });
  if (!current) throw ruleNotFound();
  if (!current.active || (current.endsOn !== null && current.endsOn < today)) throw notActive();
  const schedule = nextSchedule(current, dto);
  const plan = planEdit(current, schedule, dto.fromDate, today, now, tz);
  return {
    ...plan,
    current,
    schedule,
    movesDates: scheduleChanged(current, schedule) || plan.closeOn !== null || plan.rule.startsOn !== current.startsOn,
  };
}

/** El horario nuevo tiene que poder agendarse entero, con las mismas reglas que el alta. */
export async function assertCanMove(
  em: EntityManager,
  club: Club,
  id: string,
  courtId: string,
  rule: RecurringRule,
  now: Date,
) {
  const tz = club.timezone;
  const today = instantToLocalDate(now, tz);
  const court = await em.findOne(Court, { where: { id: courtId, clubId: club.id }, relations: { priceRules: true } });
  if (!court) throw notFound('No encontramos esa cancha.');
  if (!court.active) throw courtInactive();
  if (rule.durationMinutes % 15 !== 0) throw badDuration();
  assertHasDates(
    rule,
    rule.startsOn > today ? rule.startsOn : today,
    tz,
    now,
    // En la edición no se ve la fecha de fin: hay que nombrarla para que se entienda qué corregir.
    rule.endsOn
      ? `Este turno fijo termina el ${shortDate(rule.endsOn, tz)} y con ese cambio no le queda ninguna fecha. Elegí otro día u otras semanas.`
      : undefined,
  );
  assertFitsSchedule(court.priceRules, rule);
  const clashes = await findClashes(em, courtId, rule, tz, today, now, { ignoreRecurringId: id });
  if (clashes.length > 0) throw clashError(clashes, tz);
}

const shortDate = (date: string, tz: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return format(new TZDate(y, m - 1, d, 12, 0, tz), 'EEE d/M', { locale: es });
};
