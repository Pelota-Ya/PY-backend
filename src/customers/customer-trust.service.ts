import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { ApiError, notFound } from '@/common/api-error';
import {
  activeStrikes,
  customerTier,
  STRIKE_WINDOW_DAYS,
  WEB_ATTENDANCE_CONFIRM_DAYS,
  type CustomerTier,
  type TrustHistory,
} from './core/trust';
import { Customer } from './customer.entity';

export interface CustomerTrust {
  tier: CustomerTier;
  /** "No vino" que cuentan hoy (últimos 90 días, marcados después del último reseteo). */
  strikes: number;
}

export type TrustAction = 'trust' | 'block' | 'untrust' | 'reset';

interface HistoryRow {
  customer_id: string;
  trust_override: 'trusted' | 'blocked' | null;
  strikes_cleared_at: Date | null;
  no_shows: { startsAt: string; markedAt: string | null }[] | null;
  last_attended_start: Date | null;
}

/**
 * Historial de clientes en SU club: sus turnos más los resultados guardados de turnos borrados (customer_outcomes,
 * al borrar una cancha). Los strikes se traen con una ventana un poco más amplia que 90 días; el filtro exacto lo hace
 * la función pura. Un turno web jugado cuenta como asistencia recién vencido el plazo para marcar "no vino" ($4); los
 * que cargó el club cuentan en el momento.
 */
const HISTORY_SQL = `
  WITH outcomes AS (
    SELECT customer_id, CASE status WHEN 'no_show' THEN 'no_show' ELSE 'attended' END AS outcome,
           starts_at, no_show_at AS marked_at, source
    FROM bookings
    WHERE club_id = $1 AND customer_id = ANY($3::uuid[]) AND status IN ('no_show', 'completed')
    UNION ALL
    SELECT customer_id, outcome, starts_at, marked_at, source
    FROM customer_outcomes
    WHERE club_id = $1 AND customer_id = ANY($3::uuid[])
  )
  SELECT c.id AS customer_id, c.trust_override, c.strikes_cleared_at,
         json_agg(json_build_object('startsAt', o.starts_at, 'markedAt', o.marked_at))
           FILTER (WHERE o.outcome = 'no_show' AND o.starts_at > $2) AS no_shows,
         max(o.starts_at) FILTER (WHERE o.outcome = 'attended' AND (o.source <> 'web' OR o.starts_at <= $4))
           AS last_attended_start
  FROM customers c
  LEFT JOIN outcomes o ON o.customer_id = c.id
  WHERE c.club_id = $1 AND c.id = ANY($3::uuid[])
  GROUP BY c.id`;

const DAY_MS = 24 * 3600_000;

@Injectable()
export class CustomerTrustService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /** Nivel de un cliente. Pasar `em` para leer dentro de la transacción de la reserva (después del lock). */
  async trustOf(clubId: string, customerId: string, now: Date, em?: EntityManager): Promise<CustomerTrust> {
    const trust = (await this.trustOfMany(clubId, [customerId], now, em)).get(customerId);
    if (!trust) throw notFound('No encontramos ese cliente.');
    return trust;
  }

  /** Nivel de varios clientes en una sola consulta (agenda del día). */
  async trustOfMany(
    clubId: string,
    customerIds: string[],
    now: Date,
    em?: EntityManager,
  ): Promise<Map<string, CustomerTrust>> {
    const ids = [...new Set(customerIds)];
    if (!ids.length) return new Map();
    const strikesSince = new Date(now.getTime() - (STRIKE_WINDOW_DAYS + 1) * DAY_MS);
    const webAttendedBefore = new Date(now.getTime() - WEB_ATTENDANCE_CONFIRM_DAYS * DAY_MS);
    const rows: HistoryRow[] = await (em ?? this.ds.manager).query(HISTORY_SQL, [
      clubId,
      strikesSince,
      ids,
      webAttendedBefore,
    ]);
    return new Map(
      rows.map((r) => {
        const h: TrustHistory = {
          trustOverride: r.trust_override,
          strikesClearedAt: r.strikes_cleared_at,
          noShows: (r.no_shows ?? []).map((n) => ({
            startsAt: new Date(n.startsAt),
            markedAt: n.markedAt ? new Date(n.markedAt) : null,
          })),
          lastAttendedStart: r.last_attended_start,
        };
        return [r.customer_id, { tier: customerTier(h, now), strikes: activeStrikes(h, now).length }];
      }),
    );
  }

  /** Lock del cliente (mismo que toma la reserva web): serializa reservas y cambios de nivel del mismo número. */
  async lock(em: EntityManager, clubId: string, customerId: string) {
    await em
      .getRepository(Customer)
      .findOne({ where: { id: customerId, clubId }, lock: { mode: 'pessimistic_write' } });
  }

  /**
   * Acción del club sobre un cliente (queda registrado quién y cuándo):
   * - trust: de confianza (sin tope).
   * - block: bloqueado para la web (puede seguir reservando por teléfono con el club).
   * - untrust: quita la confianza. Los "no vino" siguen contando: con 2 en 90 días queda bloqueado.
   * - reset: desbloquear. Saca la marca manual y deja sin efecto los "no vino" marcados hasta ahora (si no, un
   *   bloqueado por faltazos seguiría bloqueado).
   */
  async applyAction(clubId: string, customerId: string, action: TrustAction, userId: string, now = new Date()) {
    const audit = { trustUpdatedAt: now, trustUpdatedByUserId: userId };
    const patch: Partial<Customer> =
      action === 'trust'
        ? { trustOverride: 'trusted', ...audit }
        : action === 'block'
          ? { trustOverride: 'blocked', ...audit }
          : action === 'untrust'
            ? { trustOverride: null, ...audit }
            : { trustOverride: null, strikesClearedAt: now, ...audit };
    const r = await this.ds.getRepository(Customer).update({ id: customerId, clubId }, patch);
    if (r.affected !== 1) throw notFound('No encontramos ese cliente.');
    return this.trustOf(clubId, customerId, now);
  }
}

/**
 * Bloqueado o sobre el tope: la MISMA respuesta. Así nadie puede usar la reserva para averiguar si un número está
 * bloqueado en un club o cuántos turnos tiene.
 */
export const webBookingLimitReached = () =>
  new ApiError(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'TOO_MANY_BOOKINGS',
    'Con este número ya no podés reservar más turnos por la web en este club. Escribile al club: te anotan este turno o te habilitan para reservar más.',
  );
