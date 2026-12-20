import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { instantToLocalDate } from '@/availability/core/local-time';
import { ACCOUNT_OFFER_WEEKS, type AccountOfferWeek, NO_OFFER } from '@/funnel/core/account-offer';
import { fillWeeks, firstWeekOf, TEAM_TIMEZONE } from '@/stats/core/weeks';

/** Cuántos jugadores guardan sus datos en una cuenta después de reservar. Todos los clubes juntos y sin datos personales. */
@Injectable()
export class AdminAccountOfferService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async weekly(now = new Date()) {
    const today = instantToLocalDate(now, TEAM_TIMEZONE);
    const from = firstWeekOf(today, ACCOUNT_OFFER_WEEKS);
    const rows: AccountOfferWeek[] = await this.ds.query(
      `SELECT to_char(date_trunc('week', day::timestamp), 'YYYY-MM-DD') AS week,
              count(DISTINCT (club_id, visit_id)) FILTER (WHERE name = 'account_offer_view')::int AS views,
              count(DISTINCT (club_id, visit_id)) FILTER (WHERE name = 'account_offer_tapped')::int AS tapped,
              count(DISTINCT (club_id, visit_id)) FILTER (WHERE name = 'account_ready')::int AS ready
       FROM visit_events
       WHERE day BETWEEN $1 AND $2 AND name IN ('account_offer_view', 'account_offer_tapped', 'account_ready')
       GROUP BY 1`,
      [from, today],
    );
    return { weeks: fillWeeks(rows, today, ACCOUNT_OFFER_WEEKS, NO_OFFER) };
  }
}
