import { TZDate } from '@date-fns/tz';
import { format } from 'date-fns';
import { addLocalDays, daysBetween, instantToLocalDate, MINUTES_PER_DAY } from '@/availability/core/local-time';
import { isEveryWeek, type Occurrence, occurrencesBetween, type RecurringRule } from '../occurrences';

const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

export interface TimedItem {
  startsAt: Date;
  endsAt: Date;
}

/**
 * Cada reserva o bloqueo que se pisa con alguna fecha futura del turno fijo (intervalos `[inicio, fin)`).
 * Mira también la fecha anterior a cada reserva: un turno fijo de las 23:30 puede terminar en la madrugada siguiente.
 */
export function bookingClashes<T extends TimedItem>(
  rule: RecurringRule,
  items: T[],
  tz: string,
  now: Date,
  /** Fechas del turno fijo que no van a usar su horario (movidas, salteadas o ya empezadas). */
  skipDates: ReadonlySet<string> = new Set(),
): { item: T; occurrence: Occurrence }[] {
  const out: { item: T; occurrence: Occurrence }[] = [];
  for (const item of items) {
    const from = addLocalDays(instantToLocalDate(item.startsAt, tz), -1);
    const days = daysBetween(from, instantToLocalDate(item.endsAt, tz)) + 1;
    const hit = occurrencesBetween(rule, from, days, tz).find(
      (o) => !skipDates.has(o.date) && o.startsAt > now && o.startsAt < item.endsAt && item.startsAt < o.endsAt,
    );
    if (hit) out.push({ item, occurrence: hit });
  }
  return out;
}

/**
 * Dos turnos fijos de la misma cancha se pisan si alguna fecha real de uno se cruza con una del otro. Se comparan
 * fechas concretas (no las vigencias crudas): vigencias que se cruzan sin un día en común no chocan, y la última
 * noche de uno sí choca con la primera madrugada del otro. Si los dos van todas las semanas, alcanza con mirar los
 * primeros 9 días del período en que rigen los dos (uno antes, por las madrugadas). Si alguno va solo algunas semanas
 * del mes, pueden cruzarse recién en un mes con 5º lunes (o, cruzando la medianoche, en el último día de un mes largo):
 * se miran 430 días. Con `today`, se mira desde hoy: lo que ya pasó no choca (al editar, `startsOn` puede ser viejo).
 */
export function rulesOverlap(
  a: RecurringRule,
  b: RecurringRule,
  tz: string,
  today = '',
  /** Fechas de `a` que no van a usar su horario. */
  skipDates: ReadonlySet<string> = new Set(),
): boolean {
  if (!sameWeekTime(a, b)) return false;
  const open = '9999-12-31';
  const from = addLocalDays(
    [a.startsOn, b.startsOn, today].reduce((x, y) => (x > y ? x : y)),
    -1,
  );
  const lastA = a.endsOn ?? open;
  const lastB = b.endsOn ?? open;
  const to = addLocalDays(lastA < lastB ? lastA : lastB, 1);
  const span = isEveryWeek(a.weeksOfMonth) && isEveryWeek(b.weeksOfMonth) ? 9 : 430;
  // Si en las primeras fechas se saltea alguna, hay que mirar una más adelante por cada una.
  const days = Math.min(daysBetween(from, to) + 1, span + skipDates.size * 7);
  if (days <= 0) return false;
  const occB = occurrencesBetween(b, from, days, tz);
  return occurrencesBetween(a, from, days, tz).some(
    (x) => !skipDates.has(x.date) && occB.some((y) => x.startsAt < y.endsAt && y.startsAt < x.endsAt),
  );
}

/** Si el día y la hora se cruzan en la semana (también por la medianoche). Evita recorrer fechas de los que nunca se tocan. */
function sameWeekTime(a: RecurringRule, b: RecurringRule): boolean {
  const week = 7 * MINUTES_PER_DAY;
  const gap = (b.dayOfWeek - a.dayOfWeek) * MINUTES_PER_DAY + b.startMinute - a.startMinute;
  const mod = (n: number) => ((n % week) + week) % week;
  return mod(gap) < a.durationMinutes || mod(-gap) < b.durationMinutes;
}

export type Clash =
  | {
      type: 'booking' | 'block';
      bookingId: string;
      startsAt: string;
      endsAt: string;
      customerName: string | null;
      blockReason: string | null;
    }
  | {
      type: 'recurring';
      recurringBookingId: string;
      dayOfWeek: number;
      startMinute: number;
      durationMinutes: number;
      weeksOfMonth: number[];
      label: string | null;
      customerName: string;
    };

/** "Choca con el turno de Juan del martes 8/12 a las 21:00." (+ "Hay 2 choques más." si hay varios). */
export function clashMessage(clashes: Clash[], tz: string, total = clashes.length): string {
  const [first] = clashes;
  const rest = total - 1;
  const more = rest === 0 ? '' : rest === 1 ? ' Hay 1 choque más.' : ` Hay ${rest} choques más.`;
  return `Choca con ${describeClash(first, tz)}.${more}`;
}

export function describeClash(c: Clash, tz: string): string {
  if (c.type === 'recurring') {
    const who = c.label ?? c.customerName;
    const weeks = isEveryWeek(c.weeksOfMonth) ? '' : `${ordinals(c.weeksOfMonth)} `;
    return `el turno fijo de ${who} (${weeks}${DAYS[c.dayOfWeek]} ${hhmm(c.startMinute)})`;
  }
  const start = new TZDate(new Date(c.startsAt).getTime(), tz);
  const end = new TZDate(new Date(c.endsAt).getTime(), tz);
  const day = `${DAYS[start.getDay()]} ${format(start, 'd/M')}`;
  if (c.type === 'block') {
    const reason = c.blockReason ? ` (${c.blockReason})` : '';
    return `el bloqueo del ${day} de ${format(start, 'HH:mm')} a ${format(end, 'HH:mm')}${reason}`;
  }
  const who = c.customerName ? ` de ${c.customerName}` : '';
  return `el turno${who} del ${day} a las ${format(start, 'HH:mm')}`;
}

/** "1º y 2º", "1º, 3º y 5º". */
function ordinals(weeks: number[]): string {
  const list = weeks.map((w) => `${w}º`);
  return list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} y ${list[list.length - 1]}`;
}

function hhmm(minute: number): string {
  const m = minute % MINUTES_PER_DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
