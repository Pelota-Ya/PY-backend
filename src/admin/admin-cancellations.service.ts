import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { addLocalDays, instantToLocalDate, localToInstant } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import { STRIKES_TO_BLOCK } from '@/customers/core/trust';
import { resolvePeriod, type StatsPeriod } from '@/stats/core/periods';
import { TEAM_TIMEZONE } from '@/stats/core/weeks';
import { byLost, type CancellationRow, summarizeCancellations } from './core/cancellations';

type Totals = Omit<CancellationRow, 'id' | 'name' | 'slug' | 'lifecycle' | 'cancellationHours'> & { clubId: string };

const NO_TOTALS: Omit<Totals, 'clubId'> = {
  taken: 0,
  byCustomer: 0,
  byClub: 0,
  bySystem: 0,
  late: 0,
  played: 0,
  noShows: 0,
  lostIncome: 0,
  repeatNoShowCustomers: 0,
  blockedCustomers: 0,
};

/**
 * Cancelaciones y faltazos de cada club: si la política de cancelación y los strikes andan. Por los turnos del período
 * que ya empezaron (los que se cancelan para más adelante cuentan cuando llega su día).
 * shortcut: una reserva que el club rechazó antes de aprobarla cuenta como cancelada por el club, porque la base no
 * guarda que estaba pendiente (igual que en AdminApprovalsService).
 */
@Injectable()
export class AdminCancellationsService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async list(period: StatsPeriod, now = new Date()) {
    const clubs: Pick<Club, 'id' | 'name' | 'slug' | 'lifecycle' | 'timezone' | 'cancellationHours'>[] =
      await this.ds.query(
        `SELECT id, name, slug, lifecycle, timezone, cancellation_hours AS "cancellationHours"
         FROM clubs WHERE lifecycle IN ('pilot', 'active') ORDER BY name, id`,
      );
    // Cada club con su propio período: la fecha local depende de su zona horaria.
    const ranges = clubs.map((c) => resolvePeriod(period, instantToLocalDate(now, c.timezone)).current);
    const oldest = ranges.reduce((min, r) => (r.from < min ? r.from : min), ranges[0]?.from ?? '9999-12-31');
    // Corte grueso por instante para usar el índice; el exacto es por el día local de cada club.
    const since = localToInstant(addLocalDays(oldest, -1), 0, TEAM_TIMEZONE);
    const totals: Totals[] = clubs.length
      ? await this.ds.query(
          `WITH r AS (
             SELECT c.id AS club_id, c.timezone, c.cancellation_hours, x.from_day, x.to_day
             FROM unnest($1::uuid[], $2::date[], $3::date[]) AS x(club_id, from_day, to_day)
             JOIN clubs c ON c.id = x.club_id
           ),
           t AS (
             SELECT b.club_id, b.customer_id, b.status, b.price, b.cancelled_by,
                    b.starts_at - b.cancelled_at < make_interval(hours => r.cancellation_hours) AS is_late
             FROM r JOIN bookings b ON b.club_id = r.club_id
             WHERE b.kind = 'booking' AND b.status <> 'pending_approval'
               AND b.cancel_reason IS DISTINCT FROM 'approval_expired'
               AND b.starts_at >= $4 AND b.starts_at < $5
               AND (b.starts_at AT TIME ZONE r.timezone)::date BETWEEN r.from_day AND r.to_day
           ),
           o AS (
             SELECT o.club_id, o.customer_id, o.outcome
             FROM r JOIN customer_outcomes o ON o.club_id = r.club_id
             WHERE o.starts_at >= $4 AND o.starts_at < $5
               AND (o.starts_at AT TIME ZONE r.timezone)::date BETWEEN r.from_day AND r.to_day
           ),
           misses AS (
             SELECT club_id, customer_id FROM t WHERE status = 'no_show' AND customer_id IS NOT NULL
             UNION ALL
             SELECT club_id, customer_id FROM o WHERE outcome = 'no_show'
           )
           SELECT r.club_id AS "clubId",
                  count(t.club_id)::int AS taken,
                  count(*) FILTER (WHERE t.status = 'cancelled' AND t.cancelled_by = 'customer')::int AS "byCustomer",
                  count(*) FILTER (WHERE t.status = 'cancelled' AND t.cancelled_by = 'club')::int AS "byClub",
                  count(*) FILTER (WHERE t.status = 'cancelled' AND t.cancelled_by = 'system')::int AS "bySystem",
                  count(*) FILTER (WHERE t.status = 'cancelled' AND t.cancelled_by IN ('customer', 'club') AND t.is_late)::int
                    AS late,
                  (count(*) FILTER (WHERE t.status IN ('confirmed', 'completed'))
                    + (SELECT count(*) FROM o WHERE o.club_id = r.club_id AND o.outcome = 'attended'))::int AS played,
                  (count(*) FILTER (WHERE t.status = 'no_show')
                    + (SELECT count(*) FROM o WHERE o.club_id = r.club_id AND o.outcome = 'no_show'))::int AS "noShows",
                  coalesce(sum(t.price) FILTER (WHERE t.status = 'no_show'), 0)::int AS "lostIncome",
                  (SELECT count(*) FROM (
                     SELECT 1 FROM misses m WHERE m.club_id = r.club_id
                     GROUP BY m.customer_id HAVING count(*) >= $6
                   ) repeat)::int AS "repeatNoShowCustomers",
                  (SELECT count(*) FROM customers k WHERE k.club_id = r.club_id AND k.trust_override = 'blocked')::int
                    AS "blockedCustomers"
           FROM r LEFT JOIN t ON t.club_id = r.club_id
           GROUP BY r.club_id`,
          [clubs.map((c) => c.id), ranges.map((r) => r.from), ranges.map((r) => r.to), since, now, STRIKES_TO_BLOCK],
        )
      : [];
    return {
      period,
      strikesToBlock: STRIKES_TO_BLOCK,
      clubs: clubs
        .map(({ timezone: _, ...club }) => {
          const { clubId: _id, ...own } = totals.find((t) => t.clubId === club.id) ?? { clubId: club.id, ...NO_TOTALS };
          return summarizeCancellations({ ...club, ...own });
        })
        .sort(byLost),
    };
  }
}
