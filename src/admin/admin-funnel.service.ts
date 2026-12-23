import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { instantToLocalDate } from '@/availability/core/local-time';
import { Club } from '@/clubs/club.entity';
import { notFound } from '@/common/api-error';
import { type Device, FUNNEL_STEPS } from '@/funnel/core/events';
import {
  biggestLoss,
  computeFunnel,
  countDevices,
  countSteps,
  type DeviceCount,
  type VisitLog,
} from '@/funnel/core/funnel';
import { resolvePeriod, type StatsPeriod } from '@/stats/core/periods';

/** Embudo de reserva para el equipo. Solo números y recorridos anónimos: ningún dato de jugadores. */
@Injectable()
export class AdminFunnelService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /**
   * Una fila por club que hoy tiene el link andando (o suspendido), con más visitas primero.
   * shortcut: sin paginar, para poder ordenar por visitas; paginar cuando haya más de 100 clubes.
   */
  async list(period: StatsPeriod, now = new Date()) {
    const clubs: Pick<Club, 'id' | 'name' | 'city' | 'timezone'>[] = await this.ds.query(
      `SELECT id, name, city, timezone FROM clubs WHERE lifecycle NOT IN ('lead','churned') ORDER BY name, id`,
    );
    const ranges = clubs.map((c) => this.range(period, c.timezone, now));
    // Cada club con su propio período: la fecha local depende de su zona horaria.
    const byClub = [clubs.map((c) => c.id), ranges.map((r) => r.from), ranges.map((r) => r.to)];
    const rows: { clubId: string; step: number; visits: number }[] = await this.ds.query(
      `SELECT club_id AS "clubId", step, count(*)::int AS visits FROM (
         SELECT e.club_id, coalesce(max(array_position($4::varchar[], e.name)), 1) AS step
         FROM unnest($1::uuid[], $2::date[], $3::date[]) AS r(club_id, from_day, to_day)
         JOIN visit_events e ON e.club_id = r.club_id AND e.day BETWEEN r.from_day AND r.to_day
         GROUP BY e.club_id, e.visit_id
       ) v GROUP BY club_id, step`,
      [...byClub, [...FUNNEL_STEPS]],
    );
    const devices: DeviceCount[] = await this.ds.query(
      `SELECT e.device, count(DISTINCT (e.club_id, e.visit_id))::int AS visits,
              count(DISTINCT (e.club_id, e.visit_id)) FILTER (WHERE e.name = 'booked')::int AS booked,
              count(*) FILTER (WHERE e.name = 'booked')::int AS bookings
       FROM unnest($1::uuid[], $2::date[], $3::date[]) AS r(club_id, from_day, to_day)
       JOIN visit_events e ON e.club_id = r.club_id AND e.day BETWEEN r.from_day AND r.to_day
       GROUP BY e.device`,
      byClub,
    );
    const items = clubs.map(({ id, name, city }) => {
      const steps = countSteps(rows.filter((r) => r.clubId === id));
      // El último paso es "reservó": por posición fija se rompía al cambiar la cantidad de pasos.
      return { id, name, city, visits: steps[0].visits, booked: steps.at(-1)!.visits, biggestLoss: biggestLoss(steps) };
    });
    return { period, devices: countDevices(devices), clubs: items.sort((a, b) => b.visits - a.visits) };
  }

  async detail(clubId: string, period: StatsPeriod, device?: Device, now = new Date()) {
    const club = await this.ds.getRepository(Club).findOneBy({ id: clubId });
    if (!club) throw notFound('No encontramos ese club.');
    const range = this.range(period, club.timezone, now);
    // shortcut: las visitas del período se procesan en memoria; pasarlo a SQL si un club supera ~50.000 por mes.
    const rows: { events: VisitLog }[] = await this.ds.query(
      `SELECT json_agg(json_build_object('name', name, 'detail', detail) ORDER BY seq) AS events
       FROM visit_events WHERE club_id = $1 AND day BETWEEN $2 AND $3 AND ($4::varchar IS NULL OR device = $4)
       GROUP BY visit_id`,
      [clubId, range.from, range.to, device ?? null],
    );
    return {
      club: { id: club.id, name: club.name },
      period,
      range,
      device: device ?? null,
      ...computeFunnel(rows.map((r) => r.events)),
      webBookings: await this.webBookings(club, range),
    };
  }

  /** Reservas web reales del período, desde que se mide al club: si difieren mucho de las medidas, la medición falla. */
  private async webBookings(club: Club, { from, to }: { from: string; to: string }): Promise<number> {
    const [r] = await this.ds.query<{ total: number }[]>(
      `SELECT count(*)::int AS total FROM bookings
       WHERE club_id = $1 AND source = 'web' AND kind = 'booking'
         AND (created_at AT TIME ZONE $4)::date BETWEEN $2 AND $3
         AND (created_at AT TIME ZONE $4)::date >= (SELECT min(day) FROM visit_events WHERE club_id = $1)`,
      [club.id, from, to, club.timezone],
    );
    return r.total;
  }

  private range(period: StatsPeriod, timezone: string, now: Date) {
    return resolvePeriod(period, instantToLocalDate(now, timezone)).current;
  }
}
