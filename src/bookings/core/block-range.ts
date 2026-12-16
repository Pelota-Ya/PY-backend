import {
  addLocalDays,
  carryOverMinutes,
  localDayOfWeek,
  localToInstant,
  MINUTES_PER_DAY,
} from '@/availability/core/local-time';
import { type BusyInterval, overlaps } from '@/availability/core/slots';

/** Lo que eligió el encargado en "Bloquear varios". Fechas locales del club, horario en minutos desde las 00:00. */
export interface BlockRangeSpec {
  fromDate: string;
  toDate: string;
  /** null = todo el día (el horario de cada cancha según sus franjas). */
  hours: { startMinute: number; endMinute: number } | null;
}

export interface CourtSchedule {
  courtId: string;
  rules: { dayOfWeek: number; startMinute: number; endMinute: number }[];
}

export interface BlockWindow {
  courtId: string;
  /** Día local al que pertenece (la jornada que abre ese día, aunque termine después de medianoche). */
  date: string;
  startsAt: Date;
  endsAt: Date;
}

export const MAX_BLOCK_DAYS = 62;
export const MAX_BLOCK_WINDOWS = 1000;
/** Turnos que se pueden cancelar en una carga (lo que el encargado puede revisar y avisar). */
export const MAX_AFFECTED = 2000;

/** Días entre dos fechas locales, contando las dos (2026-12-19 → 2026-12-21 = 3). */
export function daysInRange(fromDate: string, toDate: string): number {
  return Math.round((Date.parse(toDate) - Date.parse(fromDate)) / 86_400_000) + 1;
}

/** Fin en minutos de una franja u horario: si termina antes o justo cuando empieza, cruza la medianoche. */
const endOf = (startMinute: number, endMinute: number) =>
  endMinute <= startMinute ? MINUTES_PER_DAY + endMinute : endMinute;

/**
 * Ventanas a bloquear por cancha y por día (a lo sumo dos: lo que sigue de la jornada de ayer y la del día). Sin base.
 * - Todo el día: desde que abre la primera franja del día hasta que cierra la última (aunque sea después de medianoche).
 *   El primer día suma lo que queda de la noche anterior: el rango cubre todo el calendario desde las 00:00.
 * - Con horario: ese horario, recortado a lo que la cancha está abierta ese día (incluida la noche anterior).
 * - Un día en que la cancha está cerrada (o el horario cae fuera de sus franjas) no da ventana.
 * - Las ventanas de una cancha nunca se pisan entre sí (la constraint de la base no lo permitiría).
 */
export function blockWindows(courts: CourtSchedule[], spec: BlockRangeSpec, tz: string): BlockWindow[] {
  const days = daysInRange(spec.fromDate, spec.toDate);
  const out: BlockWindow[] = [];
  const hours = spec.hours && {
    start: spec.hours.startMinute,
    end: endOf(spec.hours.startMinute, spec.hours.endMinute),
  };
  for (let i = 0; i < days; i++) {
    const date = addLocalDays(spec.fromDate, i);
    const dow = localDayOfWeek(date, tz);
    for (const court of courts) {
      const segments: [number, number][] = [];
      // Lo que sigue abierto de la jornada de ayer después de las 00:00 (franja 18:00–02:00 del viernes → sábado
      // 00:00–02:00). Todo el día: solo el primer día (los siguientes ya lo cubre la ventana del día anterior). Con
      // horario: cada día, recortado al horario ("sábado de 00:00 a 02:00" es justo esa parte).
      const carry = carryOverMinutes(court.rules, (dow + 6) % 7);
      if (carry > 0 && (hours || i === 0)) segments.push([0, carry]);
      const rules = court.rules.filter((r) => r.dayOfWeek === dow);
      if (rules.length > 0)
        segments.push([
          Math.min(...rules.map((r) => r.startMinute)),
          Math.max(...rules.map((r) => endOf(r.startMinute, r.endMinute))),
        ]);
      for (const [from, to] of segments) {
        const start = hours ? Math.max(from, hours.start) : from;
        const end = hours ? Math.min(to, hours.end) : to;
        if (end <= start) continue;
        out.push({
          courtId: court.courtId,
          date,
          startsAt: localToInstant(date, start, tz),
          endsAt: localToInstant(date, end, tz),
        });
      }
    }
  }
  return out;
}

const QUARTER_MS = 15 * 60_000;

/** El próximo múltiplo de 15 min desde `now` (o `now` si ya lo es). */
export const nextQuarter = (now: Date) => new Date(Math.ceil(now.getTime() / QUARTER_MS) * QUARTER_MS);

/**
 * Recorta las ventanas a lo que se puede bloquear de verdad:
 * - Nada antes de ahora: arranca en el próximo múltiplo de 15 min.
 * - Nada encima de `keep` de la misma cancha: bloqueos que ya existen y turnos que ya empezaron (no se cancelan).
 *   La ventana se parte en los huecos que quedan.
 */
export function clipWindows(
  windows: BlockWindow[],
  keep: (BusyInterval & { courtId: string })[],
  now: Date,
): BlockWindow[] {
  const from = nextQuarter(now);
  const out: BlockWindow[] = [];
  for (const w of windows) {
    let pieces: BlockWindow[] = [{ ...w, startsAt: w.startsAt < from ? from : w.startsAt }];
    const busy = keep.filter((k) => k.courtId === w.courtId).sort((a, b) => +a.startsAt - +b.startsAt);
    for (const b of busy) {
      pieces = pieces.flatMap((p) => {
        if (!overlaps(p, b)) return [p];
        const left = { ...p, endsAt: b.startsAt };
        const right = { ...p, startsAt: b.endsAt };
        return [left, right];
      });
    }
    out.push(...pieces.filter((p) => p.endsAt > p.startsAt));
  }
  return out;
}

/** Turnos (no bloqueos) que se pisan con alguna ventana: son los que hay que cancelar. */
export function affectedBy<T extends BusyInterval & { courtId: string }>(windows: BlockWindow[], items: T[]): T[] {
  return items.filter((it) => windows.some((w) => w.courtId === it.courtId && overlaps(w, it)));
}
