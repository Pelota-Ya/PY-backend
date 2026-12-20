import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { addLocalDays, instantToLocalDate } from '@/availability/core/local-time';
import { ACCOUNT_OFFER_WEEKS, type AccountOfferWeek, fillWeeks, mondayOf } from '@/funnel/core/account-offer';

/** La semana se arma con el día local de cada club, guardado en el evento; "hoy" se toma en la hora argentina. */
const TEAM_TIMEZONE = 'America/Argentina/Buenos_Aires';

/** Cuántos jugadores guardan sus datos en una cuenta después de reservar. Todos los clubes juntos y sin datos personales. */
@Injectable()
export class AdminAccountOfferService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async weekly(now = new Date()) {
    const today = instantToLocalDate(now, TEAM_TIMEZONE);
    const from = addLocalDays(mondayOf(today), -(ACCOUNT_OFFER_WEEKS - 1) * 7);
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
    return { weeks: fillWeeks(rows, today) };
  }
}
