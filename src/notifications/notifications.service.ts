import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { ClubMember } from '@/clubs/club-member.entity';
import { NotificationDismissal } from './notification-dismissal.entity';

export const NOTIFICATION_DAYS = 7;
export const MAX_NOTIFICATIONS = 50;

export type NotificationType =
  | 'pending_approval'
  | 'recurring_conflict'
  | 'recurring_request'
  | 'customer_cancelled'
  | 'approval_expired'
  | 'new_booking';

interface Row {
  key: string;
  type: NotificationType;
  at: Date;
  customerName: string | null;
  courtName: string;
  startsAt: Date;
}

/** Esperan una decisión del club: siguen en la campana hasta que se resuelven (sin los 7 días, sin quitar ni eliminar). */
const TO_SOLVE = `ARRAY['pending_approval', 'recurring_conflict', 'recurring_request']`;

/**
 * Cada reserva web da una sola notificación, con su último estado. Lo que hace el club no se notifica.
 * Las fechas van truncadas a milisegundos: es lo que conoce el panel, y con los microsegundos de Postgres la última
 * notificación vista o eliminada seguiría siendo "posterior" a sí misma.
 */
const LIST_SQL = `
  WITH events AS (
    SELECT b.id || ':created' AS key,
      CASE
        WHEN b.status = 'pending_approval' THEN 'pending_approval'
        WHEN b.recurring_request = 'pending' AND b.starts_at > $4 THEN 'recurring_request'
        ELSE 'new_booking'
      END AS type,
      b.created_at AS at, b.submitted_name, b.customer_id, NULL AS label, b.court_id, b.starts_at
    FROM bookings b
    WHERE b.club_id = $1 AND b.source = 'web' AND b.status <> 'cancelled'
      AND (b.created_at > $3 OR b.status = 'pending_approval' OR (b.recurring_request = 'pending' AND b.starts_at > $4))
    UNION ALL
    SELECT b.id || ':cancelled',
      CASE WHEN b.cancelled_by = 'customer' THEN 'customer_cancelled' ELSE 'approval_expired' END,
      b.cancelled_at, b.submitted_name, b.customer_id, NULL, b.court_id, b.starts_at
    FROM bookings b
    WHERE b.club_id = $1 AND b.status = 'cancelled' AND b.cancelled_at > $3
      AND (b.cancelled_by = 'customer' OR b.cancel_reason = 'approval_expired')
    UNION ALL
    SELECT rc.id || ':conflict', 'recurring_conflict', rc.created_at, NULL, r.customer_id, r.label, r.court_id, rc.starts_at
    FROM recurring_conflicts rc JOIN recurring_bookings r ON r.id = rc.recurring_booking_id
    WHERE rc.club_id = $1 AND NOT rc.resolved AND rc.starts_at > $4
  )
  SELECT e.key, e.type, date_trunc('milliseconds', e.at) AS at,
    COALESCE(e.submitted_name, e.label, cu.name) AS "customerName", c.name AS "courtName", e.starts_at AS "startsAt"
  FROM events e
  JOIN courts c ON c.id = e.court_id
  LEFT JOIN customers cu ON cu.id = e.customer_id
  WHERE e.type = ANY(${TO_SOLVE}) OR (
    ($5::timestamptz IS NULL OR date_trunc('milliseconds', e.at) > $5)
    AND NOT EXISTS (SELECT 1 FROM notification_dismissals d WHERE d.member_id = $2 AND d.key = e.key)
  )
  ORDER BY
    COALESCE(array_position(${TO_SOLVE}, e.type), 4),
    CASE WHEN e.type = ANY(${TO_SOLVE}) THEN e.starts_at END,
    e.at DESC, e.key
  LIMIT ${MAX_NOTIFICATIONS}`;

/** Campana del panel: se calcula al leer, sin una tabla de avisos. Solo se guarda lo que cada persona vio o quitó. */
@Injectable()
export class NotificationsService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  /** Primero lo que hay que resolver (lo más próximo arriba) y después las novedades (lo último arriba). */
  async list(member: ClubMember, now = new Date()) {
    const rows = await this.ds.query<Row[]>(LIST_SQL, [
      member.clubId,
      member.id,
      daysBefore(now),
      now,
      member.notificationsClearedAt,
    ]);
    const items = rows.map((r) => ({ ...r, unread: r.at > member.notificationsSeenAt }));
    return { unread: items.filter((i) => i.unread).length, items };
  }

  /** `until`: la más nueva que tiene en pantalla, así no se da por vista una que entró en el medio. */
  async markSeen(member: ClubMember, until: Date, now = new Date()) {
    await this.ds.query(
      `UPDATE club_members SET notifications_seen_at = GREATEST(notifications_seen_at, LEAST($2::timestamptz, $3::timestamptz)) WHERE id = $1`,
      [member.id, until, now],
    );
  }

  // shortcut: compara por fecha, así que también quita las novedades que no entraron en las 50 (o una que se estaba
  // guardando en ese instante). Lo que hay que resolver no se elimina. Si un club pasa de 50 por semana, recibir las
  // claves mostradas.
  async clear(member: ClubMember, until: Date, now = new Date()) {
    await this.ds.query(
      `UPDATE club_members SET notifications_cleared_at = GREATEST(notifications_cleared_at, LEAST($2::timestamptz, $3::timestamptz)) WHERE id = $1`,
      [member.id, until, now],
    );
  }

  async dismiss(member: ClubMember, key: string, now = new Date()) {
    const repo = this.ds.getRepository(NotificationDismissal);
    // Solo si es de este club: con claves inventadas se podría llenar la tabla.
    await this.ds.query(
      `INSERT INTO notification_dismissals (member_id, key)
       SELECT $1, $2::text
       WHERE EXISTS (SELECT 1 FROM bookings WHERE id = split_part($2::text, ':', 1)::uuid AND club_id = $3)
          OR EXISTS (SELECT 1 FROM recurring_conflicts WHERE id = split_part($2::text, ':', 1)::uuid AND club_id = $3)
       ON CONFLICT DO NOTHING`,
      [member.id, key, member.clubId],
    );
    // Lo quitado hace más de 7 días ya no entra en la lista: no hace falta recordarlo.
    await repo
      .createQueryBuilder()
      .delete()
      .where('member_id = :id AND created_at < :limit', { id: member.id, limit: daysBefore(now) })
      .execute();
  }
}

const daysBefore = (now: Date) => new Date(now.getTime() - NOTIFICATION_DAYS * 24 * 3600_000);
