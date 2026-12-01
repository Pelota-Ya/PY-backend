import { localDayOfWeek, localToInstant, MINUTES_PER_DAY } from './local-time';

/** Franja horaria de una cancha: abre de startMinute a endMinute (hora local) con un precio. end <= start = cruza la medianoche. */
export interface PriceRuleInput {
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  price: number;
}

export interface BusyInterval {
  startsAt: Date;
  endsAt: Date;
}

export interface Slot {
  startsAt: Date;
  endsAt: Date;
  price: number;
  available: boolean;
}

export interface BuildSlotsInput {
  rules: PriceRuleInput[];
  /** Fecha local del club, YYYY-MM-DD. */
  date: string;
  timezone: string;
  slotMinutes: number;
  busy: BusyInterval[];
  now: Date;
  /** Anticipación mínima para reservar (minutos). */
  minLeadMinutes: number;
}

/** [a, b) y [c, d) se pisan si a < d y c < b. Intervalos semiabiertos: 20–21 y 21–22 NO se pisan. */
export function overlaps(a: BusyInterval, b: BusyInterval): boolean {
  return a.startsAt < b.endsAt && b.startsAt < a.endsAt;
}

/**
 * Horarios de un día para una cancha. Función pura: no lee la hora del sistema ni la base.
 * - Los slots se alinean al inicio de cada franja.
 * - Un slot entra solo si termina dentro de su franja.
 * - El precio es el de la franja donde EMPIEZA el turno.
 * - available = false si se pisa con algo ocupado o empieza antes de now + minLead.
 */
export function buildSlots(input: BuildSlotsInput): Slot[] {
  const { rules, date, timezone, slotMinutes, busy, now, minLeadMinutes } = input;
  if (slotMinutes <= 0) throw new Error('slotMinutes debe ser positivo');
  const dow = localDayOfWeek(date, timezone);
  const earliest = new Date(now.getTime() + minLeadMinutes * 60_000);

  const slots: Slot[] = [];
  for (const rule of rules.filter((r) => r.dayOfWeek === dow).sort((a, b) => a.startMinute - b.startMinute)) {
    const end = rule.endMinute <= rule.startMinute ? rule.endMinute + MINUTES_PER_DAY : rule.endMinute;
    for (let start = rule.startMinute; start + slotMinutes <= end; start += slotMinutes) {
      const slot = {
        startsAt: localToInstant(date, start, timezone),
        endsAt: localToInstant(date, start + slotMinutes, timezone),
      };
      const taken = busy.some((b) => overlaps(slot, b));
      slots.push({ ...slot, price: rule.price, available: !taken && slot.startsAt >= earliest });
    }
  }
  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}
