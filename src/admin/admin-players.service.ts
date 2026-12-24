import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { BookingSource, BookingStatus } from '@/bookings/booking.entity';
import { notFound } from '@/common/api-error';
import { phoneFilter } from '@/customers/customer-directory.service';
import type { PlayerListDto } from './admin-players.dto';
import { phoneEnding, type PlayerCounts, type PlayerSort } from './core/player-stats';

const PAGE_SIZE = 20;
const HISTORY_LIMIT = 30;

/**
 * Turnos de cada cliente (un cliente = un celular en un club), con todos los que reservó alguna vez: web, cargados por
 * el club y fechas de turnos fijos. $1 = ahora. De una cancha borrada quedan los jugados y los faltazos
 * (`customer_outcomes`); sus cancelados se borraron con ella. Quien no tiene ningún turno no aparece.
 * `only` recorta los turnos antes de agruparlos: sin eso, abrir una ficha suma los de toda la plataforma.
 */
const own = (only: string) => `
  WITH t AS (
    SELECT customer_id, starts_at, cancelled_by, player_id,
           CASE WHEN status = 'cancelled' THEN 'cancelled'
                WHEN status = 'no_show' THEN 'no_show'
                WHEN status = 'completed' OR (status = 'confirmed' AND starts_at < $1) THEN 'played'
                ELSE 'upcoming' END AS outcome
    FROM bookings WHERE kind = 'booking' AND customer_id IS NOT NULL AND ${only}
    UNION ALL
    SELECT customer_id, starts_at, NULL, NULL, CASE outcome WHEN 'no_show' THEN 'no_show' ELSE 'played' END
    FROM customer_outcomes WHERE ${only}
  ),
  own AS (
    SELECT c.id, c.club_id, c.name, c.phone_e164, c.created_at, c.updated_at, s.*
    FROM customers c
    JOIN (
      SELECT customer_id, count(*) AS total,
             count(*) FILTER (WHERE outcome = 'played') AS played,
             count(*) FILTER (WHERE outcome = 'upcoming') AS upcoming,
             count(*) FILTER (WHERE outcome = 'no_show') AS no_shows,
             count(*) FILTER (WHERE outcome = 'cancelled') AS cancelled,
             count(*) FILTER (WHERE outcome = 'cancelled' AND cancelled_by = 'customer') AS cancelled_by_player,
             max(starts_at) FILTER (WHERE outcome = 'played') AS last_played_at,
             bool_or(player_id IS NOT NULL) AS has_account
      FROM t GROUP BY customer_id
    ) s ON s.customer_id = c.id
  )`;

/** Los números de una persona: la suma de sus clientes. */
const COUNTS = `
  sum(total)::int AS total, sum(played)::int AS played, sum(upcoming)::int AS upcoming,
  sum(no_shows)::int AS "noShows", sum(cancelled)::int AS cancelled,
  sum(cancelled_by_player)::int AS "cancelledByPlayer", max(last_played_at) AS "lastPlayedAt"`;

const ORDER: Record<PlayerSort, string> = {
  bookings: 'total DESC',
  cancelled: 'cancelled DESC, total DESC',
  noShows: '"noShows" DESC, total DESC',
  recent: '"lastPlayedAt" DESC NULLS LAST, total DESC',
};

interface PersonRow extends PlayerCounts {
  id: string;
  name: string;
  phone: string;
  lastPlayedAt: Date | null;
}

/** Una persona = un celular, aunque reserve en varios clubes (en cada uno es un cliente distinto). */
@Injectable()
export class AdminPlayersService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /** Con `clubId`, los números son solo los de ese club. El celular nunca sale completo en la lista. */
  async list({ q, clubId, sort, page }: PlayerListDto, now = new Date()) {
    const params: unknown[] = [now, clubId ?? null];
    // La búsqueda va en HAVING: si coincide el nombre que usó en un club, igual se suman todos.
    let match = 'true';
    const text = q?.trim();
    if (text) {
      const phone = /^[\d\s()+-]+$/.test(text) ? phoneFilter(text) : null;
      params.push(phone ? phone.value : `%${text.replace(/[\\%_]/g, '\\$&')}%`);
      if (phone) match = phone.exact ? 'phone_e164 = $3' : 'phone_e164 LIKE $3';
      else match = 'bool_or(unaccent(name) ILIKE unaccent($3))';
    }
    const people = `${own('($2::uuid IS NULL OR club_id = $2)')}
      SELECT (array_agg(id ORDER BY created_at, id))[1] AS id, phone_e164 AS phone,
             (array_agg(name ORDER BY updated_at DESC, id))[1] AS name,
             count(*)::int AS "clubsCount", bool_or(has_account) AS "hasAccount", ${COUNTS}
      FROM own
      GROUP BY phone_e164 HAVING ${match}`;
    const [rows, [{ total }], clubs] = await Promise.all([
      this.ds.query<(PersonRow & { clubsCount: number; hasAccount: boolean })[]>(
        `SELECT * FROM (${people}) p ORDER BY ${ORDER[sort]}, lower(unaccent(name)), phone
         LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
        params,
      ),
      this.ds.query<{ total: number }[]>(`SELECT count(*)::int AS total FROM (${people}) p`, params),
      this.ds.query<{ id: string; name: string }[]>(
        `SELECT id, name FROM clubs c WHERE EXISTS (SELECT 1 FROM customers k WHERE k.club_id = c.id)
         ORDER BY lower(unaccent(name)), id`,
      ),
    ]);
    return {
      items: rows.map(({ phone, ...person }) => ({ ...person, phoneEnding: phoneEnding(phone) })),
      total,
      page,
      pageSize: PAGE_SIZE,
      clubs,
    };
  }

  /** Ficha: el celular completo, sus cuentas, los números de cada club y sus últimos turnos. */
  async detail(id: string, now = new Date()) {
    const [person] = await this.ds.query<Omit<PersonRow, 'id'>[]>(
      `${own(`customer_id IN (SELECT id FROM customers WHERE phone_e164 = (SELECT phone_e164 FROM customers WHERE id = $2))`)}
       SELECT phone_e164 AS phone, (array_agg(name ORDER BY updated_at DESC, id))[1] AS name, ${COUNTS}
       FROM own GROUP BY phone_e164`,
      [now, id],
    );
    if (!person) throw notFound('No encontramos a esa persona.');
    const [clubs, accounts, bookings] = await Promise.all([
      this.ds.query<(PlayerCounts & { id: string; name: string; customerName: string; lastPlayedAt: Date | null })[]>(
        `${own('customer_id IN (SELECT id FROM customers WHERE phone_e164 = $2)')}
         SELECT cl.id, cl.name, own.name AS "customerName", ${COUNTS}
         FROM own JOIN clubs cl ON cl.id = own.club_id
         GROUP BY cl.id, own.name ORDER BY total DESC, cl.name, cl.id`,
        [now, person.phone],
      ),
      // La cuenta sale de los turnos que reservó con ella, no del celular que tenga cargado (no está verificado).
      this.ds.query<{ name: string; email: string }[]>(
        `SELECT p.name, p.email FROM players p
         WHERE p.id IN (SELECT b.player_id FROM bookings b JOIN customers c ON c.id = b.customer_id
                        WHERE c.phone_e164 = $1 AND b.player_id IS NOT NULL)
         ORDER BY p.created_at, p.id`,
        [person.phone],
      ),
      this.ds.query<
        {
          id: string;
          startsAt: Date;
          status: BookingStatus;
          source: BookingSource;
          cancelledBy: 'customer' | 'club' | 'system' | null;
          clubName: string;
          courtName: string;
        }[]
      >(
        `SELECT b.id, b.starts_at AS "startsAt", b.status, b.source, b.cancelled_by AS "cancelledBy",
                cl.name AS "clubName", ct.name AS "courtName"
         FROM bookings b
         JOIN customers c ON c.id = b.customer_id
         JOIN clubs cl ON cl.id = b.club_id
         JOIN courts ct ON ct.id = b.court_id
         WHERE c.phone_e164 = $1 AND b.kind = 'booking'
         ORDER BY b.starts_at DESC, b.id LIMIT ${HISTORY_LIMIT}`,
        [person.phone],
      ),
    ]);
    return { id, ...person, accounts, clubs, bookings };
  }
}
