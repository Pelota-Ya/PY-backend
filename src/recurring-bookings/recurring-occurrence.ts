import { HttpStatus } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import { addLocalDays, instantToLocalDate, isValidLocalDate } from '@/availability/core/local-time';
import { Booking } from '@/bookings/booking.entity';
import { slotTaken } from '@/bookings/booking-insert';
import type { Club } from '@/clubs/club.entity';
import { ApiError, isPgError, PG } from '@/common/api-error';
import { Customer } from '@/customers/customer.entity';
import { occurrencesBetween, type Occurrence } from './occurrences';
import { RecurringBooking } from './recurring-booking.entity';
import { notActive, ruleNotFound } from './recurring-errors';

const error = (status: HttpStatus, code: string, message: string) => new ApiError(status, code, message);
/** Hasta dónde se puede tocar una fecha suelta o hacer empezar un cambio. */
export const MAX_DAYS_AHEAD = 366;
/** Reintentos si choca el código corto (muy improbable). */
const CODE_ATTEMPTS = 3;

export interface LockedOccurrence {
  rule: RecurringBooking;
  /** Cuándo le toca esa fecha según el turno fijo. null: es una fecha movida de un día que ya no le toca. */
  occ: Occurrence | null;
  /** La fila guardada de esa fecha (agendada, movida o salteada), si ya existe. */
  row: Booking | null;
}

/**
 * Lock del cliente de un turno fijo, antes que el de la regla y el de la cancha: el mismo orden que la reserva web y la
 * aprobación de pedidos. Guardar una reserva o un turno fijo toma al cliente por la clave foránea; si se tomara recién
 * ahí, se trabaría con una reserva web de ese mismo cliente en esa cancha. NO KEY: no frena al job, que agenda con la
 * regla tomada.
 */
export async function lockRuleCustomer(em: EntityManager, clubId: string, ruleId: string) {
  const rule = await em.findOne(RecurringBooking, {
    where: { id: ruleId, clubId },
    select: { id: true, customerId: true },
  });
  if (!rule) throw ruleNotFound();
  await em.findOne(Customer, { where: { id: rule.customerId, clubId }, lock: { mode: 'for_no_key_update' } });
}

/**
 * La regla con lock exclusivo y la fecha pedida, validada: que sea de este turno fijo, que no haya pasado y que no
 * hayan empezado a jugar. Con el lock no se cruza con una edición, una baja ni el job de la noche.
 */
export async function lockOccurrence(
  em: EntityManager,
  club: Club,
  id: string,
  date: string,
  now: Date,
): Promise<LockedOccurrence> {
  if (!isValidLocalDate(date)) throw error(HttpStatus.BAD_REQUEST, 'BAD_DATE', 'La fecha no es válida.');
  await lockRuleCustomer(em, club.id, id);
  const rule = await em.findOne(RecurringBooking, {
    where: { id, clubId: club.id },
    lock: { mode: 'pessimistic_write' },
  });
  if (!rule) throw ruleNotFound();
  if (!rule.active) throw notActive();
  const occ: Occurrence | null = occurrencesBetween(rule, date, 1, club.timezone)[0] ?? null;
  const row = await em.findOneBy(Booking, { recurringBookingId: id, occurrenceDate: date });
  if (!occ && !row?.occurrenceMoved)
    throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'NOT_AN_OCCURRENCE', 'Ese día no le toca a este turno fijo.');
  if ((row ?? occ).startsAt <= now) throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'PAST_DATE', 'Esa fecha ya pasó.');
  if (row?.startedAt) throw error(HttpStatus.CONFLICT, 'ALREADY_STARTED', 'Ese turno ya empezó.');
  if (date > addLocalDays(instantToLocalDate(now, club.timezone), MAX_DAYS_AHEAD))
    throw error(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_FAR', 'Se pueden cambiar fechas de hasta un año adelante.');
  return { rule, occ, row };
}

/**
 * Dónde y cuándo volvería a quedar una fecha salteada: donde la habían movido o, si no, en el horario de hoy del turno
 * fijo (pudo cambiar después de saltearla). null: ese día ya no le toca.
 */
export function unskipSlot(rule: RecurringBooking, row: Booking, tz: string) {
  if (row.occurrenceMoved) return { courtId: row.courtId, startsAt: row.startsAt, endsAt: row.endsAt };
  const occ = occurrencesBetween(rule, row.occurrenceDate!, 1, tz)[0];
  return occ ? { courtId: rule.courtId, startsAt: occ.startsAt, endsAt: occ.endsAt } : null;
}

/** Corre el cambio en una transacción: si la cancha se ocupó, SLOT_TAKEN; si chocó el código corto, reintenta. */
export async function occurrenceTransaction(ds: DataSource, change: (em: EntityManager) => Promise<void>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ds.transaction(change);
    } catch (e) {
      if (isPgError(e, PG.EXCLUSION_VIOLATION)) throw slotTaken();
      const codeTaken =
        isPgError(e, PG.UNIQUE_VIOLATION) && (e as { constraint?: string }).constraint === 'bookings_club_code_uq';
      if (!codeTaken || attempt >= CODE_ATTEMPTS) throw e;
    }
  }
}
