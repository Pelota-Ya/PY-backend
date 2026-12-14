import { type EntityManager, In, LessThan, MoreThan } from 'typeorm';
import { addLocalDays, localToInstant } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { bookingClashes, type Clash, rulesOverlap } from './core/clashes';
import type { RecurringRule } from './occurrences';
import { RecurringBooking } from './recurring-booking.entity';

/**
 * Todo lo que le impide a un turno fijo ocupar sus fechas futuras en esa cancha: otros turnos fijos activos y
 * reservas o bloqueos activos. Las fechas ya agendadas de un turno fijo que choca se informan una sola vez (como
 * turno fijo). Corre dentro de la transacción de quien llama.
 */
export async function findClashes(
  em: EntityManager,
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
  const [rules, bookings] = await Promise.all([
    em.find(RecurringBooking, { where: { courtId, active: true }, relations: { customer: true } }),
    em.find(Booking, {
      where: {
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

  const clashingRules = rules.filter(
    (r) => r.id !== ignoreRecurringId && (r.endsOn === null || r.endsOn >= today) && rulesOverlap(rule, r, tz, today),
  );
  const ruleIds = new Set(clashingRules.map((r) => r.id));
  const clashes: Clash[] = clashingRules.map((r) => ({
    type: 'recurring',
    recurringBookingId: r.id,
    dayOfWeek: r.dayOfWeek,
    startMinute: r.startMinute,
    durationMinutes: r.durationMinutes,
    weeksOfMonth: r.weeksOfMonth,
    label: r.label,
    customerName: r.customer.name,
  }));
  const others = bookings.filter(
    (b) =>
      !excludeBookingIds.has(b.id) &&
      !(b.recurringBookingId && (ruleIds.has(b.recurringBookingId) || b.recurringBookingId === ignoreRecurringId)),
  );
  for (const { item: b } of bookingClashes(rule, others, tz, now)) {
    clashes.push({
      type: b.kind,
      bookingId: b.id,
      startsAt: b.startsAt.toISOString(),
      endsAt: b.endsAt.toISOString(),
      customerName: b.customer?.name ?? null,
      blockReason: b.blockReason,
    });
  }
  return clashes;
}
