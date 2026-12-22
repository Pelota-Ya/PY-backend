import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { instantToLocalDate } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import { type DemandCellRow, topCells } from '@/funnel/core/demand';
import { SINGLE_SCREEN_SINCE } from '@/funnel/core/events';
import { resolvePeriod, type StatsPeriod } from '@/stats/core/periods';

interface TotalsRow {
  clubId: string;
  /** Visitas que vieron los horarios: `times_view` antes de la pantalla única, `club_view` desde entonces. */
  timesVisits: number;
  /** Visitas que vieron los horarios y se fueron sin reservar. */
  leftWithoutBooking: number;
  /** Visitas que encontraron un día todo lleno. */
  fullDayVisits: number;
  /** Veces que el turno se ocupó mientras confirmaban. */
  slotTaken: number;
  /** Primer día con el turno buscado medido (la web lo manda desde 2026-12). */
  measuredSince: string | null;
}

/**
 * Demanda que el club no atendió: días que estaban llenos, turnos que se ocuparon al confirmar y gente que vio los
 * horarios y se fue. Con el día y la hora buscados ("el jueves a las 21 te buscaron 14 veces"), sale el argumento para
 * subir el precio de esa franja o sumar una cancha. Solo números anónimos.
 */
@Injectable()
export class AdminDemandService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async list(period: StatsPeriod, now = new Date()) {
    const clubs: Pick<Club, 'id' | 'name' | 'slug' | 'lifecycle' | 'timezone'>[] = await this.ds.query(
      `SELECT id, name, slug, lifecycle, timezone FROM clubs WHERE lifecycle IN ('pilot','active') ORDER BY name, id`,
    );
    // Cada club con su propio período: la fecha local depende de su zona horaria.
    const ranges = clubs.map((c) => resolvePeriod(period, instantToLocalDate(now, c.timezone)).current);
    const byClub = [clubs.map((c) => c.id), ranges.map((r) => r.from), ranges.map((r) => r.to)];
    const events = `unnest($1::uuid[], $2::date[], $3::date[]) AS r(club_id, from_day, to_day)
       JOIN visit_events e ON e.club_id = r.club_id AND e.day BETWEEN r.from_day AND r.to_day`;

    const totals: TotalsRow[] = await this.ds.query(
      `WITH v AS (
         SELECT e.club_id, e.visit_id,
                bool_or(e.name = 'times_view' OR (e.name = 'club_view' AND e.day >= $4::date)) AS saw_times,
                bool_or(e.name = 'booked') AS booked,
                bool_or(e.name = 'no_slots') AS full_day,
                count(*) FILTER (WHERE e.name = 'confirm_error' AND e.detail = 'slot_taken') AS taken,
                min(e.day) FILTER (WHERE e.wanted_day IS NOT NULL) AS measured
         FROM ${events}
         GROUP BY e.club_id, e.visit_id
       )
       SELECT club_id AS "clubId",
              count(*) FILTER (WHERE saw_times)::int AS "timesVisits",
              count(*) FILTER (WHERE saw_times AND NOT booked)::int AS "leftWithoutBooking",
              count(*) FILTER (WHERE full_day)::int AS "fullDayVisits",
              coalesce(sum(taken), 0)::int AS "slotTaken",
              to_char(min(measured), 'YYYY-MM-DD') AS "measuredSince"
       FROM v GROUP BY club_id`,
      [...byClub, SINGLE_SCREEN_SINCE],
    );
    // Visitas distintas por celda: alguien que vuelve tres veces al jueves lleno es una persona, no tres.
    // Los horarios elegidos ya llegan sin día ni hora si la visita reservó: quedan los que eligió y no reservó.
    const cells: DemandCellRow[] = await this.ds.query(
      `SELECT e.club_id AS "clubId",
              CASE e.name WHEN 'no_slots' THEN 'full' WHEN 'slot_selected' THEN 'wanted' ELSE 'taken' END AS kind,
              e.wanted_day AS "wantedDay", e.wanted_hour AS "wantedHour",
              count(DISTINCT e.visit_id)::int AS visits
       FROM ${events}
       WHERE e.wanted_day IS NOT NULL
         AND (e.name IN ('no_slots', 'slot_selected') OR (e.name = 'confirm_error' AND e.detail = 'slot_taken'))
       GROUP BY 1, 2, 3, 4`,
      byClub,
    );

    const items = clubs.map(({ id, name, slug, lifecycle }, i) => {
      const t = totals.find((x) => x.clubId === id);
      return {
        id,
        name,
        slug,
        lifecycle,
        // Fechas locales del club: el admin las usa para avisar si el día y la hora no se midieron todo el período.
        from: ranges[i].from,
        to: ranges[i].to,
        timesVisits: t?.timesVisits ?? 0,
        leftWithoutBooking: t?.leftWithoutBooking ?? 0,
        fullDayVisits: t?.fullDayVisits ?? 0,
        slotTaken: t?.slotTaken ?? 0,
        measuredSince: t?.measuredSince ?? null,
        fullDays: topCells(cells, id, 'full').map(({ dayOfWeek, visits }) => ({ dayOfWeek, visits })),
        takenSlots: topCells(cells, id, 'taken'),
        wantedSlots: topCells(cells, id, 'wanted'),
      };
    });
    // Primero los que más demanda perdieron: días llenos y turnos que se ocuparon pesan igual.
    items.sort(
      (a, b) =>
        b.fullDayVisits + b.slotTaken - (a.fullDayVisits + a.slotTaken) ||
        b.timesVisits - a.timesVisits ||
        a.name.localeCompare(b.name),
    );
    return { period, clubs: items };
  }
}
