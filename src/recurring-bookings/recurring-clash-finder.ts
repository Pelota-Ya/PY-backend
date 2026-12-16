import { type EntityManager, In, LessThan, MoreThan, MoreThanOrEqual, Not } from 'typeorm';
import { addLocalDays, localToInstant } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { bookingClashes, type Clash, rulesOverlap } from './core/clashes';
import { occurrencesBetween, type RecurringRule } from './occurrences';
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
 * Lo que ocupa esa cancha en un horario puntual, para una sola fecha de un turno fijo (moverla, volver a agendarla o
 * mostrarla en la vista previa). De los otros turnos fijos cuentan sus reservas ya agendadas y las fechas que todavía
 * no se agendaron; una fecha que el club salteó o movió deja libre su horario de siempre.
 */
export async function findDateClashes(
  em: EntityManager,
  clubId: string,
  courtId: string,
  slot: { startsAt: Date; endsAt: Date },
  date: string,
  tz: string,
  ignoreRecurringId: string,
): Promise<Clash[]> {
  const [bookings, rules] = await Promise.all([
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
    em.find(RecurringBooking, {
      where: { clubId, courtId, active: true, id: Not(ignoreRecurringId) },
      relations: { customer: true },
    }),
  ]);
  // Un día antes y uno después, por los turnos que cruzan la medianoche.
  const hits = rules.flatMap((r) =>
    occurrencesBetween(r, addLocalDays(date, -1), 3, tz)
      .filter((o) => o.startsAt < slot.endsAt && slot.startsAt < o.endsAt)
      .map((o) => ({ rule: r, date: o.date })),
  );
  const saved = hits.length
    ? await em.find(Booking, {
        where: hits.map((x) => ({ recurringBookingId: x.rule.id, occurrenceDate: x.date })),
        select: { id: true, recurringBookingId: true, occurrenceDate: true },
      })
    : [];
  return [
    ...bookings.filter((b) => b.recurringBookingId !== ignoreRecurringId).map(bookingClash),
    ...hits
      .filter((x) => !saved.some((b) => b.recurringBookingId === x.rule.id && b.occurrenceDate === x.date))
      .map((x) => ruleClash(x.rule)),
  ];
}

const ruleClash = (r: RecurringBooking): Clash => ({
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
