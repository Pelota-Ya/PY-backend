import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, MoreThanOrEqual } from 'typeorm';
import { daysBetween, instantToLocalDate } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import type { Club } from '@/clubs/club.entity';
import { ApiError } from '@/common/api-error';
import { describeClash } from './core/clashes';
import { type Occurrence, occurrencesBetween } from './occurrences';
import { findDateClashes } from './recurring-clash-finder';
import type { UpdateRecurringBookingDto } from './recurring-bookings.dto';
import { assertCanMove, prepareEdit } from './recurring-edit-check';

/** Cuántas fechas se muestran con el cambio, y cuántas de las que quedan como estaban antes de que empiece. */
const DATES_AFTER = 6;
const DATES_BEFORE = 2;

export interface PreviewDate {
  date: string;
  startsAt: string;
  endsAt: string;
  courtId: string;
  /** unchanged: queda como estaba · free: se agenda · clash: ocupada · moved / skipped: ya la cambió el encargado ·
   * cancelled: estaba agendada y ese día ya no le toca. */
  status: 'unchanged' | 'free' | 'clash' | 'moved' | 'skipped' | 'cancelled';
  /** Con qué choca, ej. "el turno de Martín del lunes 12/1 a las 22:00". */
  clash: string | null;
}

/** Muestra cómo quedarían las próximas fechas con una edición, y si se puede guardar. No guarda nada. */
@Injectable()
export class RecurringPreviewService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async preview(club: Club, id: string, dto: UpdateRecurringBookingDto, now = new Date()) {
    const em = this.ds.manager;
    const tz = club.timezone;
    const today = instantToLocalDate(now, tz);
    const edit = await prepareEdit(em, club, id, dto, now);
    const { current, schedule, rule, closeOn } = edit;

    // El mismo chequeo que al guardar: mira todas las fechas, no solo las que se muestran.
    let problem: { code: string; message: string } | null = null;
    try {
      await assertCanMove(em, club, id, edit, now);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      problem = { code: (e.getResponse() as { code: string }).code, message: e.message };
    }

    const rows = await em.find(Booking, { where: { recurringBookingId: id, occurrenceDate: MoreThanOrEqual(today) } });
    // La de hoy que ya empezó (o ya se jugó) queda como está: no se vuelve a agendar a la hora nueva.
    const started = new Set(rows.filter((r) => r.startedAt || r.startsAt <= now).map((r) => r.occurrenceDate));
    const open = (o: Occurrence) => o.startsAt > now && !started.has(o.date);
    const rowOf = (date: string) => rows.find((r) => r.occurrenceDate === date);
    const view = (o: Occurrence, courtId: string, status: PreviewDate['status'], clash: string | null = null) => ({
      date: o.date,
      startsAt: o.startsAt.toISOString(),
      endsAt: o.endsAt.toISOString(),
      courtId,
      status,
      clash,
    });
    /** Una fecha que el encargado ya cambió a mano se respeta: no importa el horario nuevo. */
    const handled = (o: Occurrence, courtId: string): PreviewDate | null => {
      const row = rowOf(o.date);
      if (!row) return null;
      if (!ACTIVE_STATUSES.includes(row.status)) return view(o, courtId, 'skipped');
      return row.occurrenceMoved
        ? view({ date: o.date, startsAt: row.startsAt, endsAt: row.endsAt }, row.courtId, 'moved')
        : null;
    };

    const before = closeOn
      ? occurrencesBetween(current, today, daysBetween(today, closeOn) + 1, tz)
          .filter(open)
          .slice(-DATES_BEFORE)
          .map((o) => handled(o, current.courtId) ?? view(o, current.courtId, 'unchanged'))
      : [];

    const from = rule.startsOn > today ? rule.startsOn : today;
    const next = occurrencesBetween(rule, from, 372, tz).filter(open).slice(0, DATES_AFTER);
    const after: PreviewDate[] = [];
    for (const o of next) {
      const done = handled(o, schedule.courtId);
      if (done) {
        after.push(done);
        continue;
      }
      const row = rowOf(o.date);
      const same =
        row?.courtId === schedule.courtId &&
        row.startsAt.getTime() === o.startsAt.getTime() &&
        row.endsAt.getTime() === o.endsAt.getTime();
      const [clash] = same ? [] : await findDateClashes(em, club.id, schedule.courtId, o, o.date, tz, id);
      after.push(
        view(
          o,
          schedule.courtId,
          same ? 'unchanged' : clash ? 'clash' : 'free',
          clash ? describeClash(clash, tz) : null,
        ),
      );
    }
    // Fechas movidas a mano de un día que ya no le toca al horario nuevo: siguen agendadas.
    const last = next.at(-1)?.date ?? from;
    const kept = rows
      .filter(
        (r) =>
          r.occurrenceMoved &&
          !started.has(r.occurrenceDate) &&
          ACTIVE_STATUSES.includes(r.status) &&
          r.occurrenceDate! >= from &&
          r.occurrenceDate! <= last &&
          !next.some((o) => o.date === r.occurrenceDate),
      )
      .map((r) => view({ date: r.occurrenceDate!, startsAt: r.startsAt, endsAt: r.endsAt }, r.courtId, 'moved'));

    // Las agendadas de un día que deja de tocarle: se cancelan al guardar, y el encargado tiene que saberlo antes.
    const cutoff = dto.fromDate && dto.fromDate > today ? dto.fromDate : today;
    const cancelled = rows
      .filter(
        (r) =>
          !r.occurrenceMoved &&
          ACTIVE_STATUSES.includes(r.status) &&
          !started.has(r.occurrenceDate) &&
          r.occurrenceDate! >= cutoff &&
          occurrencesBetween(rule, r.occurrenceDate!, 1, tz).length === 0,
      )
      .map((r) => view({ date: r.occurrenceDate!, startsAt: r.startsAt, endsAt: r.endsAt }, r.courtId, 'cancelled'));

    return {
      dates: [...before, ...after, ...kept, ...cancelled].sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
      problem,
    };
  }
}
