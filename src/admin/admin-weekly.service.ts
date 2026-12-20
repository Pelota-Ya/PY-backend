import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { addLocalDays, instantToLocalDate, localToInstant } from '@/availability/core/local-time';
import { Club } from '@/clubs/club.entity';
import { notFound } from '@/common/api-error';
import { fillWeeks, firstWeekOf, TEAM_TIMEZONE } from '@/stats/core/weeks';

/** Semanas del gráfico, la actual incluida: unos 3 meses. */
export const TREND_WEEKS = 12;

/** Turnos jugados de una semana, por cómo entraron. */
export interface WeeklyBookings {
  /** Lunes de la semana, YYYY-MM-DD. */
  week: string;
  web: number;
  manual: number;
  recurring: number;
}

const NO_BOOKINGS = { web: 0, manual: 0, recurring: 0 };

/**
 * Turnos jugados por semana, de todos los clubes o de uno. Mismo criterio que "Reservas últimos 7 días" del Inicio:
 * por la hora del turno en la zona del club, ya empezados, sin bloqueos, cancelados ni pendientes de aprobación.
 */
@Injectable()
export class AdminWeeklyService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async bookings(clubId?: string, now = new Date()) {
    const club = clubId ? await this.ds.getRepository(Club).findOneBy({ id: clubId }) : null;
    if (clubId && !club) throw notFound('No encontramos ese club.');
    const today = instantToLocalDate(now, TEAM_TIMEZONE);
    const from = firstWeekOf(today, TREND_WEEKS);
    // Corte grueso por instante para usar el índice; el exacto es por el día local de cada club.
    const since = localToInstant(addLocalDays(from, -1), 0, TEAM_TIMEZONE);
    const rows: WeeklyBookings[] = await this.ds.query(
      `SELECT to_char(date_trunc('week', (b.starts_at AT TIME ZONE c.timezone)::date::timestamp), 'YYYY-MM-DD') AS week,
              count(*) FILTER (WHERE b.source = 'web')::int AS web,
              count(*) FILTER (WHERE b.source = 'manual')::int AS manual,
              count(*) FILTER (WHERE b.source = 'recurring')::int AS recurring
       FROM bookings b JOIN clubs c ON c.id = b.club_id
       WHERE b.kind = 'booking' AND b.status NOT IN ('cancelled', 'pending_approval')
         AND b.starts_at >= $1 AND b.starts_at < $2
         AND (b.starts_at AT TIME ZONE c.timezone)::date >= $3
         AND ($4::uuid IS NULL OR b.club_id = $4)
       GROUP BY 1`,
      [since, now, from, clubId ?? null],
    );
    return {
      club: club && { id: club.id, name: club.name },
      weeks: fillWeeks(rows, today, TREND_WEEKS, NO_BOOKINGS),
    };
  }
}
