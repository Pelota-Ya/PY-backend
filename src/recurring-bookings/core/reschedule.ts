import { normalizeWeeks, occurrencesBetween, type RecurringRule } from '../occurrences';

/** Lo que define dónde y cuándo cae un turno fijo. Si cambia algo de esto, cambian sus fechas. */
export interface Schedule {
  courtId: string;
  dayOfWeek: number;
  startMinute: number;
  durationMinutes: number;
  weeksOfMonth: number[];
}

/** El horario después de aplicar una edición: lo que no se manda queda como estaba. */
export function nextSchedule(current: Schedule, patch: Partial<Schedule>): Schedule {
  const weeks = patch.weeksOfMonth ?? current.weeksOfMonth;
  return {
    courtId: patch.courtId ?? current.courtId,
    dayOfWeek: patch.dayOfWeek ?? current.dayOfWeek,
    startMinute: patch.startMinute ?? current.startMinute,
    durationMinutes: patch.durationMinutes ?? current.durationMinutes,
    weeksOfMonth: normalizeWeeks(weeks),
  };
}

export function scheduleChanged(a: Schedule, b: Schedule): boolean {
  return (
    a.courtId !== b.courtId ||
    a.dayOfWeek !== b.dayOfWeek ||
    a.startMinute !== b.startMinute ||
    a.durationMinutes !== b.durationMinutes ||
    normalizeWeeks(a.weeksOfMonth).join() !== normalizeWeeks(b.weeksOfMonth).join()
  );
}

/**
 * Qué pasa con las fechas futuras ya guardadas de un turno fijo (agendadas o salteadas) cuando cambia su horario.
 * - Las que el encargado movió a mano quedan como están (`moved`): eso ya lo arregló con el cliente.
 * - Las que empiezan a la misma hora que una fecha del horario nuevo se conservan (cambia la cancha o el final).
 * - Las salteadas cuyo día sigue teniendo fecha en el horario nuevo se conservan con la hora nueva: si el club salteó
 *   el martes 15 y después corre el turno a las 21:30, el martes 15 sigue salteado.
 * - Las demás se dan de baja (las agendadas se cancelan; las salteadas de un día que ya no le toca se olvidan).
 * Pura.
 */
export function planReschedule<
  T extends { startsAt: Date; endsAt: Date; occurrenceDate: string | null; occurrenceMoved: boolean; skipped: boolean },
>(rows: T[], rule: RecurringRule, tz: string) {
  const keep: { row: T; startsAt: Date; endsAt: Date }[] = [];
  const drop: T[] = [];
  const moved: T[] = [];
  for (const row of rows) {
    if (row.occurrenceMoved && !row.skipped) {
      moved.push(row);
      continue;
    }
    const [occ] = occurrencesBetween(rule, row.occurrenceDate!, 1, tz);
    const sameStart = occ?.startsAt.getTime() === row.startsAt.getTime();
    if (occ && (sameStart || row.skipped)) keep.push({ row, startsAt: occ.startsAt, endsAt: occ.endsAt });
    else drop.push(row);
  }
  return { keep, drop, moved };
}
