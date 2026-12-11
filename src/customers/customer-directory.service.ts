import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { notFound } from '@/common/api-error';
import { normalizeArPhone } from '@/common/phone';
import { CustomerTrustService } from './customer-trust.service';
import type { CustomerTier } from './core/trust';

export const CUSTOMERS_PAGE_MAX = 100;
const HISTORY_LIMIT = 20;

/** Un jugador del club con sus números. "Jugados" y "faltazos" incluyen los de canchas que ya se borraron. */
export interface CustomerSummary {
  id: string;
  name: string;
  phone: string;
  tier: CustomerTier;
  /** "No vino" que cuentan hoy para el freno a las reservas web (últimos 90 días). */
  strikes: number;
  played: number;
  noShows: number;
  upcoming: number;
  lastPlayedAt: string | null;
  nextAt: string | null;
}

export interface CustomerBookingView {
  id: string;
  startsAt: string;
  endsAt: string;
  courtName: string;
  status: string;
  source: string;
}

interface SummaryRow {
  id: string;
  name: string;
  phone_e164: string;
  played: number;
  no_shows: number;
  upcoming: number;
  last_played_at: Date | null;
  next_at: Date | null;
}

/**
 * Números de cada cliente en SU club. Jugado = turno `completed` (lo pasa el job) o resultado guardado de una cancha
 * borrada; faltazo = `no_show`, igual. Próximo = turno activo que todavía no empezó (`now` es el parámetro con la hora).
 */
const stats = (now: string) => `
  SELECT c.id, c.name, c.phone_e164,
         count(*) FILTER (WHERE o.outcome = 'attended')::int AS played,
         count(*) FILTER (WHERE o.outcome = 'no_show')::int AS no_shows,
         count(*) FILTER (WHERE o.outcome = 'upcoming')::int AS upcoming,
         max(o.starts_at) FILTER (WHERE o.outcome = 'attended') AS last_played_at,
         min(o.starts_at) FILTER (WHERE o.outcome = 'upcoming') AS next_at
  FROM customers c
  LEFT JOIN (
    SELECT customer_id, starts_at,
           CASE WHEN status = 'completed' THEN 'attended'
                WHEN status = 'no_show' THEN 'no_show'
                WHEN status IN ('confirmed', 'pending_approval') AND starts_at >= ${now} THEN 'upcoming' END AS outcome
    FROM bookings
    WHERE club_id = $1 AND customer_id IS NOT NULL
    UNION ALL
    SELECT customer_id, starts_at, outcome FROM customer_outcomes WHERE club_id = $1
  ) o ON o.customer_id = c.id`;

/** Jugadores del club para el panel: lista con búsqueda y la ficha de cada uno. Siempre filtrado por el club. */
@Injectable()
export class CustomerDirectoryService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly trust: CustomerTrustService,
  ) {}

  /**
   * Lista ordenada por nombre (sin tildes). `q` busca por nombre (sin tildes, cualquier parte) o por celular: un número
   * completo se normaliza ("011 15-2345-6789" encuentra +5491123456789); uno parcial busca esos dígitos.
   */
  async list(
    clubId: string,
    { q, limit = 50, offset = 0 }: { q?: string; limit?: number; offset?: number },
    now = new Date(),
  ) {
    const where: string[] = ['c.club_id = $1'];
    const params: unknown[] = [clubId];
    const text = q?.trim();
    if (text) {
      const phone = /^[\d\s()+-]+$/.test(text) ? phoneFilter(text) : null;
      if (phone) {
        params.push(phone.value);
        where.push(phone.exact ? `c.phone_e164 = $${params.length}` : `c.phone_e164 LIKE $${params.length}`);
      } else {
        params.push(`%${text.replace(/[\\%_]/g, '\\$&')}%`);
        where.push(`unaccent(c.name) ILIKE unaccent($${params.length})`);
      }
    }
    const filter = where.join(' AND ');
    const [{ total }]: { total: number }[] = await this.ds.query(
      `SELECT count(*)::int AS total FROM customers c WHERE ${filter}`,
      params,
    );
    const rows: SummaryRow[] = await this.ds.query(
      `${stats(`$${params.length + 1}`)} WHERE ${filter} GROUP BY c.id
       ORDER BY lower(unaccent(c.name)), c.id LIMIT $${params.length + 2} OFFSET $${params.length + 3}`,
      [...params, now, limit, offset],
    );
    const trust = await this.trust.trustOfMany(
      clubId,
      rows.map((r) => r.id),
      now,
    );
    return { total, items: rows.map((r) => summary(r, trust.get(r.id))) };
  }

  /** Ficha: los números, los próximos turnos y los últimos 20 ya pasados (jugados, faltazos y cancelados). */
  async detail(clubId: string, customerId: string, now = new Date()) {
    const [row]: SummaryRow[] = await this.ds.query(`${stats('$2')} WHERE c.club_id = $1 AND c.id = $3 GROUP BY c.id`, [
      clubId,
      now,
      customerId,
    ]);
    if (!row) throw notFound('No encontramos ese cliente.');
    const bookings = (upcoming: boolean) =>
      this.ds.query<BookingRow[]>(
        `SELECT b.id, b.starts_at, b.ends_at, ct.name AS court_name, b.status, b.source
         FROM bookings b JOIN courts ct ON ct.id = b.court_id
         WHERE b.club_id = $1 AND b.customer_id = $2 AND ${
           upcoming ? `b.status IN ('confirmed', 'pending_approval') AND b.starts_at >= $3` : `b.starts_at < $3`
         }
         ORDER BY b.starts_at ${upcoming ? 'ASC' : 'DESC'} LIMIT ${upcoming ? CUSTOMERS_PAGE_MAX : HISTORY_LIMIT}`,
        [clubId, customerId, now],
      );
    const [next, past, trust] = await Promise.all([
      bookings(true),
      bookings(false),
      this.trust.trustOfMany(clubId, [customerId], now),
    ]);
    return {
      ...summary(row, trust.get(customerId)),
      upcomingBookings: next.map(bookingView),
      history: past.map(bookingView),
    };
  }
}

interface BookingRow {
  id: string;
  starts_at: Date;
  ends_at: Date;
  court_name: string;
  status: string;
  source: string;
}

/** Celular buscado: completo y válido → igualdad; si no, los dígitos (sin el 0 de larga distancia) en cualquier parte. */
export function phoneFilter(text: string): { exact: boolean; value: string } | null {
  const full = normalizeArPhone(text);
  if (full) return { exact: true, value: full };
  // "15 3456-7890" (sin característica, como lo dicta el jugador): el 15 no está en el E.164 guardado.
  const digits = text
    .replace(/\D/g, '')
    .replace(/^0/, '')
    .replace(/^15(?=\d{6})/, '');
  return digits.length >= 3 ? { exact: false, value: `%${digits}%` } : null;
}

function summary(r: SummaryRow, t?: { tier: CustomerTier; strikes: number }): CustomerSummary {
  return {
    id: r.id,
    name: r.name,
    phone: r.phone_e164,
    tier: t?.tier ?? 'new',
    strikes: t?.strikes ?? 0,
    played: r.played,
    noShows: r.no_shows,
    upcoming: r.upcoming,
    lastPlayedAt: r.last_played_at?.toISOString() ?? null,
    nextAt: r.next_at?.toISOString() ?? null,
  };
}

const bookingView = (b: BookingRow): CustomerBookingView => ({
  id: b.id,
  startsAt: b.starts_at.toISOString(),
  endsAt: b.ends_at.toISOString(),
  courtName: b.court_name,
  status: b.status,
  source: b.source,
});
