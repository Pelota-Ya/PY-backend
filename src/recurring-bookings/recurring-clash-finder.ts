import { type EntityManager, In, LessThan, MoreThan, MoreThanOrEqual } from 'typeorm';
import { addLocalDays, daysBetween, instantToLocalDate, localToInstant } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { bookingClashes, type Clash, rulesOverlap } from './core/clashes';
import { type Occurrence, occurrencesBetween, type RecurringRule } from './occurrences';
import { RecurringBooking } from './recurring-booking.entity';

/**
 * Todo lo que le impide a un turno fijo ocupar sus fechas futuras en esa cancha: otros turnos fijos activos y
 * reservas o bloqueos activos. Las fechas ya agendadas de un turno fijo que choca se informan una sola vez (como
 * turno fijo). Corre dentro de la transacción de quien llama.
 */
export async function findClashes(
  em: EntityManager,
  clubId: string,
  courtId: string,
  rule: RecurringRule,
  tz: string,
  today: string,
  now: Date,
  opts: {
    /** Reservas que van a pasar a ser fechas del turno fijo (pedido desde la web): no chocan con él. */
    excludeBookingIds?: ReadonlySet<string>;
    /** El turno fijo que se está editando: ni él ni sus fechas chocan con su horario nuevo. */
    ignoreRecurringId?: string;
  } = {},
): Promise<Clash[]> {
  const { excludeBookingIds = new Set<string>(), ignoreRecurringId } = opts;
  const from = localToInstant(rule.startsOn, 0, tz);
  const [own, rules, bookings] = await Promise.all([
    ignoreRecurringId
      ? em.find(Booking, { where: { recurringBookingId: ignoreRecurringId, occurrenceDate: MoreThanOrEqual(today) } })
      : [],
    em.find(RecurringBooking, { where: { clubId, courtId, active: true }, relations: { customer: true } }),
    em.find(Booking, {
      where: {
        clubId,
        courtId,
        status: In(ACTIVE_STATUSES),
        endsAt: MoreThan(from > now ? from : now),
        // Margen de un día después de la última fecha: un turno fijo nocturno termina en la madrugada siguiente.
        ...(rule.endsOn && { startsAt: LessThan(localToInstant(addLocalDays(rule.endsOn, 2), 0, tz)) }),
      },
      relations: { customer: true },
      order: { startsAt: 'ASC' },
    }),
  ]);

  // Sus fechas movidas o salteadas se conservan al editar, y la de hoy que ya empezó no se vuelve a agendar: ninguna
  // va a usar el horario nuevo, así que ahí no hay choque.
  const skipDates = new Set(
    own
      .filter((b) => b.occurrenceMoved || !ACTIVE_STATUSES.includes(b.status) || b.startedAt || b.startsAt <= now)
      .map((b) => b.occurrenceDate!),
  );
  const clashingRules = rules.filter(
    (r) =>
      r.id !== ignoreRecurringId &&
      (r.endsOn === null || r.endsOn >= today) &&
      rulesOverlap(rule, r, tz, today, skipDates),
  );
  const ruleIds = new Set(clashingRules.map((r) => r.id));
  const clashes: Clash[] = clashingRules.map(ruleClash);
  const others = bookings.filter(
    (b) =>
      !excludeBookingIds.has(b.id) &&
      !(b.recurringBookingId && (ruleIds.has(b.recurringBookingId) || b.recurringBookingId === ignoreRecurringId)),
  );
  for (const { item: b } of bookingClashes(rule, others, tz, now, skipDates)) {
    clashes.push(bookingClash(b));
  }
  return clashes;
}

/**
 * Fechas de turnos fijos que todavía no se agendaron y se pisan con alguno de esos horarios. El job agenda 4 semanas
 * adelante: más allá no hay reserva guardada y la constraint no puede ver el choque. Una fecha que el club salteó o
 * movió deja libre su horario de siempre, y una que ya empezó no se va a agendar.
 */
export async function findUnscheduledDates(
  em: EntityManager,
  clubId: string,
  slots: { courtId: string; startsAt: Date; endsAt: Date }[],
  tz: string,
  now: Date,
): Promise<({ rule: RecurringBooking } & Occurrence)[]> {
  if (slots.length === 0) return [];
  const rules = await em.find(RecurringBooking, {
    where: { clubId, courtId: In([...new Set(slots.map((s) => s.courtId))]), active: true },
    relations: { customer: true },
    order: { dayOfWeek: 'ASC', startMinute: 'ASC' },
  });
  const first = slots.reduce((min, s) => (s.startsAt < min ? s.startsAt : min), slots[0].startsAt);
  const last = slots.reduce((max, s) => (s.endsAt > max ? s.endsAt : max), slots[0].endsAt);
  // Desde un día antes, por los turnos que cruzan la medianoche.
  const from = addLocalDays(instantToLocalDate(first, tz), -1);
  const days = daysBetween(from, instantToLocalDate(last, tz)) + 1;
  const hits = rules.flatMap((rule) => {
    const own = slots.filter((s) => s.courtId === rule.courtId);
    return occurrencesBetween(rule, from, days, tz)
      .filter((o) => o.startsAt > now && own.some((s) => o.startsAt < s.endsAt && s.startsAt < o.endsAt))
      .map((o) => ({ rule, ...o }));
  });
  if (hits.length === 0) return [];
  const saved = await em.find(Booking, {
    where: { recurringBookingId: In(hits.map((x) => x.rule.id)), occurrenceDate: In(hits.map((x) => x.date)) },
    select: { id: true, recurringBookingId: true, occurrenceDate: true },
  });
  const savedKeys = new Set(saved.map((b) => `${b.recurringBookingId} ${b.occurrenceDate}`));
  return hits.filter((x) => !savedKeys.has(`${x.rule.id} ${x.date}`));
}

/**
 * Lo que ocupa esa cancha en un horario puntual, para una sola fecha de un turno fijo (moverla, volver a agendarla o
 * mostrarla en la vista previa): reservas y bloqueos, y las fechas de otros turnos fijos que todavía no se agendaron.
 */
export async function findDateClashes(
  em: EntityManager,
  clubId: string,
  courtId: string,
  slot: { startsAt: Date; endsAt: Date },
  tz: string,
  now: Date,
  ignoreRecurringId: string,
): Promise<Clash[]> {
  const [bookings, unscheduled] = await Promise.all([
    em.find(Booking, {
      where: {
        clubId,
        courtId,
        status: In(ACTIVE_STATUSES),
        startsAt: LessThan(slot.endsAt),
        endsAt: MoreThan(slot.startsAt),
      },
      relations: { customer: true },
      order: { startsAt: 'ASC' },
    }),
    findUnscheduledDates(em, clubId, [{ courtId, startsAt: slot.startsAt, endsAt: slot.endsAt }], tz, now),
  ]);
  return [
    ...bookings.filter((b) => b.recurringBookingId !== ignoreRecurringId).map(bookingClash),
    ...unscheduled.filter((x) => x.rule.id !== ignoreRecurringId).map((x) => ruleClash(x.rule)),
  ];
}

export const ruleClash = (r: RecurringBooking): Clash => ({
  type: 'recurring',
  recurringBookingId: r.id,
  dayOfWeek: r.dayOfWeek,
  startMinute: r.startMinute,
  durationMinutes: r.durationMinutes,
  weeksOfMonth: r.weeksOfMonth,
  label: r.label,
  customerName: r.customer.name,
});

const bookingClash = (b: Booking): Clash => ({
  type: b.kind,
  bookingId: b.id,
  startsAt: b.startsAt.toISOString(),
  endsAt: b.endsAt.toISOString(),
  customerName: b.customer?.name ?? null,
  blockReason: b.blockReason,
});
