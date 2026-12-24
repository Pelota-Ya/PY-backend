import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { addLocalDays, instantToLocalDate, localToInstant } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import { BillingService } from '@/billing/billing.service';
import { fillMonths, lastMonths, type MonthRevenue, planShare } from '@/stats/core/months';
import { TEAM_TIMEZONE } from '@/stats/core/weeks';

type Row = MonthRevenue & { clubId: string };

/**
 * Plata que pasa por Pelota Ya: la suma del precio de los turnos jugados de cada club, por mes. Sirve para justificar
 * el precio del plan ("por acá pasaron $2,1M y nos pagás $25.000") y, más adelante, para calcular la seña.
 * Mismo criterio que los ingresos del resumen del panel: confirmados o jugados que ya empezaron, sin faltazos (no se
 * cobran), bloqueos, cancelados ni pendientes. Cada turno va al mes de su hora de inicio en la zona del club.
 */
@Injectable()
export class AdminRevenueService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly billing: BillingService,
  ) {}

  async list(now = new Date()) {
    const months = lastMonths(instantToLocalDate(now, TEAM_TIMEZONE));
    // Corte grueso por instante para usar el índice; el exacto es por el mes local de cada club.
    const since = localToInstant(addLocalDays(`${months[0]}-01`, -1), 0, TEAM_TIMEZONE);
    const clubs: Pick<Club, 'id' | 'name' | 'slug' | 'lifecycle'>[] = await this.ds.query(
      `SELECT id, name, slug, lifecycle FROM clubs WHERE lifecycle IN ('pilot', 'active') ORDER BY name, id`,
    );
    const rows: Row[] = await this.ds.query(
      `SELECT b.club_id AS "clubId",
              to_char(b.starts_at AT TIME ZONE c.timezone, 'YYYY-MM') AS month,
              coalesce(sum(b.price), 0)::int AS income,
              coalesce(sum(b.price) FILTER (WHERE b.source = 'web' AND b.recurring_booking_id IS NULL), 0)::int
                AS "webIncome",
              count(*)::int AS bookings,
              count(*) FILTER (WHERE b.price IS NULL)::int AS unpriced
       FROM bookings b JOIN clubs c ON c.id = b.club_id
       WHERE b.kind = 'booking' AND b.status IN ('confirmed', 'completed')
         AND b.starts_at >= $1 AND b.starts_at < $2
         AND c.lifecycle IN ('pilot', 'active')
         AND to_char(b.starts_at AT TIME ZONE c.timezone, 'YYYY-MM') = ANY($3::text[])
       GROUP BY 1, 2`,
      [since, now, months],
    );
    const fees = await this.billing.fees();
    const items = clubs.map((club) => {
      const own = fillMonths(
        rows.filter((r) => r.clubId === club.id).map(({ clubId: _, ...r }) => r),
        months,
      );
      return { ...club, months: own, planShare: planShare(own, fees.get(club.id)?.monthly ?? null) };
    });
    const total = months.map((month, i) => {
      const of = items.map((c) => c.months[i]);
      const sum = (k: keyof Omit<MonthRevenue, 'month'>) => of.reduce((acc, m) => acc + m[k], 0);
      return {
        month,
        income: sum('income'),
        webIncome: sum('webIncome'),
        bookings: sum('bookings'),
        unpriced: sum('unpriced'),
      };
    });
    // Los que más cobraron el último mes completo primero: es el número que se compara con el plan.
    items.sort(
      (a, b) => (b.months.at(-2)?.income ?? 0) - (a.months.at(-2)?.income ?? 0) || a.name.localeCompare(b.name),
    );
    return { months, total, clubs: items };
  }
}
