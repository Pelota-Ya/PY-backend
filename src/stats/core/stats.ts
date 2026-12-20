import { instantToLocalDate, instantToLocalMinute, localDayOfWeek } from '@/availability/core/local-time';
import { overlaps } from '@/availability/core/slots';
import type { BookingKind, BookingSource, BookingStatus } from '@/bookings/booking.entity';
import type { DateRange } from './periods';

export interface StatsCourtInput {
  id: string;
  name: string;
  sportCode: string;
}

/**
 * Jornada del club: las franjas que ABREN ese día, aunque terminen de madrugada (la vista de la agenda). Las ventanas
 * del rango son contiguas: cada reserva cae en una sola jornada.
 */
export interface StatsJourney {
  /** Fecha local YYYY-MM-DD. */
  date: string;
  from: Date;
  to: Date;
}

/** Un turno que la cancha ofreció en una jornada (sale de las franjas): es el denominador de la ocupación. */
export interface StatsSlotInput {
  courtId: string;
  /** Jornada a la que pertenece. */
  date: string;
  startsAt: Date;
  endsAt: Date;
}

export interface StatsBookingInput {
  courtId: string;
  startsAt: Date;
  endsAt: Date;
  price: number | null;
  status: BookingStatus;
  kind: BookingKind;
  source: BookingSource;
  /** Si es una fecha de un turno fijo. La primera fecha de un pedido aprobado sigue con `source: 'web'`. */
  recurringBookingId: string | null;
  customerId: string | null;
  customerName: string | null;
}

type BySource = Record<BookingSource, number>;

export interface HeatCell extends BySource {
  /** Día de la jornada: 0 = domingo … 6 = sábado. */
  dayOfWeek: number;
  /** Hora de la jornada en que empieza el turno: 0–23, y 24, 25… para la madrugada de una franja nocturna. */
  hour: number;
  openSlots: number;
  bookedSlots: number;
  /** bookedSlots / openSlots; null si en esa hora no se ofreció ningún turno. */
  occupancy: number | null;
  income: number;
  noShows: number;
}

export interface CourtStats {
  id: string;
  name: string;
  sportCode: string;
  openSlots: number;
  bookedSlots: number;
  occupancy: number;
  income: number;
}

export interface WeekStats extends BySource {
  from: string;
  to: string;
}

export interface PeriodStats extends DateRange {
  openSlots: number;
  bookedSlots: number;
  occupancy: number;
  income: number;
  lostIncome: number;
  bookings: number;
  bySource: BySource;
  noShows: number;
  courts: CourtStats[];
  heatmap: HeatCell[];
  weeks: WeekStats[];
  topSlots: { dayOfWeek: number; hour: number; occupancy: number }[];
  noShowCustomers: { customerId: string | null; name: string; count: number }[];
}

/** Turnos que se vendieron: los que se jugaron, los que van a jugarse y los faltazos (el club los tuvo reservados). */
export const SOLD: BookingStatus[] = ['confirmed', 'completed', 'no_show'];
/** Lo que se cobra: los faltazos quedan afuera (se cuentan como plata perdida). */
const PAID: BookingStatus[] = ['confirmed', 'completed'];

const zeroSources = (): BySource => ({ web: 0, manual: 0, recurring: 0 });
const ratio = (a: number, b: number) => (b ? a / b : 0);

/**
 * Resumen de las jornadas de un rango. Función pura: recibe los turnos ofrecidos y las reservas, no lee la base.
 * - Todo se cuenta por jornada, como la agenda: el turno de las 00:30 del sábado es del viernes a la noche.
 * - Ocupación = turnos ofrecidos que tienen una reserva vendida encima / turnos ofrecidos. Los tapados por un bloqueo
 *   (lluvia, torneo) no cuentan: la cancha no estaba disponible.
 * - Reservas, ingresos, origen y faltazos: las reservas que EMPIEZAN dentro de una jornada del rango.
 */
export function computeStats(input: {
  range: DateRange;
  timezone: string;
  journeys: StatsJourney[];
  courts: StatsCourtInput[];
  slots: StatsSlotInput[];
  bookings: StatsBookingInput[];
}): PeriodStats {
  const { range, timezone: tz, journeys, courts, slots, bookings } = input;
  const cells = new Map<string, HeatCell>();
  const cellOf = (date: string, instant: Date) => {
    const dayOfWeek = localDayOfWeek(date, tz);
    const hour = Math.floor(instantToLocalMinute(instant, tz) / 60) + (instantToLocalDate(instant, tz) > date ? 24 : 0);
    const key = `${dayOfWeek}-${hour}`;
    let cell = cells.get(key);
    if (!cell) {
      cell = {
        dayOfWeek,
        hour,
        openSlots: 0,
        bookedSlots: 0,
        occupancy: null,
        income: 0,
        noShows: 0,
        ...zeroSources(),
      };
      cells.set(key, cell);
    }
    return cell;
  };
  const byCourt = new Map(courts.map((c) => [c.id, { ...c, openSlots: 0, bookedSlots: 0, occupancy: 0, income: 0 }]));

  const sold = bookings.filter((b) => b.kind === 'booking' && SOLD.includes(b.status));
  const blocks = bookings.filter((b) => b.kind === 'block' && b.status !== 'cancelled');
  const onCourt = (list: StatsBookingInput[], courtId: string) => list.filter((b) => b.courtId === courtId);
  const soldByCourt = new Map(courts.map((c) => [c.id, onCourt(sold, c.id)]));
  const blocksByCourt = new Map(courts.map((c) => [c.id, onCourt(blocks, c.id)]));

  let openSlots = 0;
  let bookedSlots = 0;
  for (const slot of slots) {
    const court = byCourt.get(slot.courtId);
    if (!court || blocksByCourt.get(slot.courtId)!.some((b) => overlaps(slot, b))) continue;
    const cell = cellOf(slot.date, slot.startsAt);
    openSlots++;
    cell.openSlots++;
    court.openSlots++;
    if (soldByCourt.get(slot.courtId)!.some((b) => overlaps(slot, b))) {
      bookedSlots++;
      cell.bookedSlots++;
      court.bookedSlots++;
    }
  }

  const weeks: WeekStats[] = [];
  for (let i = 0; i < journeys.length; i += 7) {
    weeks.push({ from: journeys[i].date, to: journeys[Math.min(i + 6, journeys.length - 1)].date, ...zeroSources() });
  }

  const bySource = zeroSources();
  const missed = new Map<string, { customerId: string | null; name: string; count: number }>();
  let count = 0;
  let income = 0;
  let lostIncome = 0;
  let noShows = 0;
  for (const b of sold) {
    const j = journeys.findIndex((x) => b.startsAt >= x.from && b.startsAt < x.to);
    if (j < 0) continue;
    const cell = cellOf(journeys[j].date, b.startsAt);
    const price = b.price ?? 0;
    // Una fecha de turno fijo cuenta como fijo aunque haya entrado por la web (pedido aprobado) o a mano.
    const source = b.recurringBookingId ? 'recurring' : b.source;
    count++;
    bySource[source]++;
    cell[source]++;
    weeks[Math.floor(j / 7)][source]++;
    if (b.status === 'no_show') {
      noShows++;
      cell.noShows++;
      lostIncome += price;
      // Por cliente, no por nombre: dos "Juan Pérez" con celulares distintos son dos personas.
      if (b.customerName) {
        const key = b.customerId ?? `name:${b.customerName}`;
        const m = missed.get(key) ?? { customerId: b.customerId, name: b.customerName, count: 0 };
        m.count++;
        missed.set(key, m);
      }
    } else if (PAID.includes(b.status)) {
      income += price;
      cell.income += price;
      const court = byCourt.get(b.courtId);
      if (court) court.income += price;
    }
  }

  const heatmap = [...cells.values()]
    .map((c) => ({ ...c, occupancy: c.openSlots ? c.bookedSlots / c.openSlots : null }))
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.hour - b.hour);
  const topSlots = wellSampled(heatmap)
    .filter((c) => c.bookedSlots > 0)
    .sort((a, b) => b.occupancy! - a.occupancy! || b.bookedSlots - a.bookedSlots)
    .slice(0, 5)
    .map(({ dayOfWeek, hour, occupancy }) => ({ dayOfWeek, hour, occupancy: occupancy! }));

  return {
    ...range,
    openSlots,
    bookedSlots,
    occupancy: ratio(bookedSlots, openSlots),
    income,
    lostIncome,
    bookings: count,
    bySource,
    noShows,
    courts: [...byCourt.values()].map((c) => ({ ...c, occupancy: ratio(c.bookedSlots, c.openSlots) })),
    heatmap,
    weeks,
    topSlots,
    noShowCustomers: [...missed.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 5),
  };
}

export interface SlotOccupancy {
  dayOfWeek: number;
  hour: number;
  occupancy: number;
}

/**
 * Solo horas con más de la mitad de la muestra máxima: si a las 8 abre una sola cancha, un turno vendido ya es "100%"
 * y uno sin vender ya es "0%".
 */
function wellSampled(heatmap: HeatCell[]): HeatCell[] {
  const maxOpen = Math.max(0, ...heatmap.map((c) => c.openSlots));
  return heatmap.filter((c) => c.openSlots > 0 && c.openSlots > maxOpen / 2);
}

/**
 * Las horas más flojas del mapa de calor ("el martes a la tarde está al 20%"): las de menor ocupación entre las que
 * tienen muestra suficiente. A igual ocupación, primero la que más turnos ofreció (más plata sin vender).
 */
export function quietSlots(heatmap: HeatCell[], count = 3): SlotOccupancy[] {
  return wellSampled(heatmap)
    .map((c) => ({ dayOfWeek: c.dayOfWeek, hour: c.hour, occupancy: c.bookedSlots / c.openSlots, open: c.openSlots }))
    .sort((a, b) => a.occupancy - b.occupancy || b.open - a.open || a.dayOfWeek - b.dayOfWeek || a.hour - b.hour)
    .slice(0, count)
    .map(({ dayOfWeek, hour, occupancy }) => ({ dayOfWeek, hour, occupancy }));
}
