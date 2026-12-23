import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { APPROVAL_WINDOW_DAYS, type ApprovalRow, byUrgency, summarizeApprovals } from './core/approvals';

/**
 * Reservas web de jugadores nuevos que el club tiene que aprobar: cuántas aprobó, cuántas dejó vencer y cuánto tarda.
 * Un club que deja vencer turnos pierde jugadores (y nos culpa a nosotros): es una alerta de soporte.
 * - Aprobadas y vencidas: las que se resolvieron en los últimos 30 días (por `approved_at` y `cancelled_at`).
 * - Pendientes: las que siguen esperando ahora, de cualquier fecha.
 * shortcut: las rechazadas no se cuentan: un rechazo queda igual que una cancelación del club (no hay marca de que la
 * reserva estuvo pendiente). Si hace falta, guardar esa marca al crearla.
 */
@Injectable()
export class AdminApprovalsService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async list(now = new Date()) {
    const since = new Date(now.getTime() - APPROVAL_WINDOW_DAYS * 86_400_000);
    const rows: (Omit<ApprovalRow, 'nextPendingStartsAt'> & { nextPendingStartsAt: Date | null })[] =
      await this.ds.query(
        `WITH b AS (
           SELECT club_id, price, starts_at, created_at, status, approved_at,
                  approved_at >= $1 AS is_approved,
                  cancel_reason = 'approval_expired' AND cancelled_at >= $1 AS is_expired
           FROM bookings
           WHERE kind = 'booking'
             AND (approved_at >= $1 OR (cancel_reason = 'approval_expired' AND cancelled_at >= $1)
                  OR status = 'pending_approval')
         )
         SELECT c.id, c.name, c.slug, c.lifecycle,
                count(*) FILTER (WHERE b.is_approved)::int AS approved,
                count(*) FILTER (WHERE b.is_expired)::int AS expired,
                coalesce(sum(b.price) FILTER (WHERE b.is_expired), 0)::int AS "lostIncome",
                percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM b.approved_at - b.created_at) / 60)
                  FILTER (WHERE b.is_approved) AS "medianMinutes",
                count(*) FILTER (WHERE b.status = 'pending_approval')::int AS pending,
                min(b.starts_at) FILTER (WHERE b.status = 'pending_approval') AS "nextPendingStartsAt"
         FROM b JOIN clubs c ON c.id = b.club_id
         WHERE c.lifecycle IN ('pilot', 'active')
         GROUP BY c.id`,
        [since],
      );
    return {
      days: APPROVAL_WINDOW_DAYS,
      clubs: rows
        .map((r) =>
          summarizeApprovals({ ...r, medianMinutes: r.medianMinutes === null ? null : Number(r.medianMinutes) }),
        )
        .sort(byUrgency),
    };
  }
}
