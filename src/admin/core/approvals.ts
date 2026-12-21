import { APPROVAL_DEADLINE_HOURS } from '@/bookings/booking.entity';
import type { ClubLifecycle } from '@/clubs/club.entity';

/** Días hacia atrás que mira la alerta. */
export const APPROVAL_WINDOW_DAYS = 30;
/** Con menos vencidas, una sola reserva no alcanza para decir que el club "deja vencer": puede ser un descuido. */
export const MIN_EXPIRED_TO_ALERT = 2;
/** Proporción de vencidas (sobre aprobadas + vencidas) desde la que el club necesita una llamada. */
export const EXPIRED_SHARE_TO_ALERT = 0.2;

/** Una fila por club, tal como sale de la base. */
export interface ApprovalRow {
  id: string;
  name: string;
  slug: string;
  lifecycle: ClubLifecycle;
  approved: number;
  expired: number;
  lostIncome: number;
  /** Mediana de minutos entre que entró la reserva y el club la aprobó. null si no aprobó ninguna. */
  medianMinutes: number | null;
  pending: number;
  /** Inicio del turno pendiente más próximo. */
  nextPendingStartsAt: Date | null;
}

export interface ClubApprovals {
  id: string;
  name: string;
  slug: string;
  lifecycle: ClubLifecycle;
  approved: number;
  expired: number;
  /** Vencidas sobre aprobadas + vencidas, de 0 a 1. Las rechazadas no entran: la base no las distingue. */
  expiredShare: number;
  /** Plata de los turnos vencidos (el precio de cada uno). */
  lostIncome: number;
  medianMinutesToApprove: number | null;
  pending: number;
  /** Cuándo vence la pendiente más próxima (el turno menos el plazo de aprobación), ISO. */
  nextDeadline: string | null;
  /** Deja vencer reservas seguido: hay que llamarlo. */
  needsAttention: boolean;
}

/** Resumen de aprobación de un club. Función pura: recibe la fila de la base. */
export function summarizeApprovals(row: ApprovalRow): ClubApprovals {
  const resolved = row.approved + row.expired;
  const expiredShare = resolved ? row.expired / resolved : 0;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    lifecycle: row.lifecycle,
    approved: row.approved,
    expired: row.expired,
    expiredShare,
    lostIncome: row.lostIncome,
    medianMinutesToApprove: row.medianMinutes === null ? null : Math.round(row.medianMinutes),
    pending: row.pending,
    nextDeadline: row.nextPendingStartsAt
      ? new Date(row.nextPendingStartsAt.getTime() - APPROVAL_DEADLINE_HOURS * 3_600_000).toISOString()
      : null,
    needsAttention: row.expired >= MIN_EXPIRED_TO_ALERT && expiredShare >= EXPIRED_SHARE_TO_ALERT,
  };
}

/** Primero los que hay que llamar, después los que tienen pendientes y después los que más vencieron. */
export function byUrgency(a: ClubApprovals, b: ClubApprovals): number {
  return (
    Number(b.needsAttention) - Number(a.needsAttention) ||
    Number(b.pending > 0) - Number(a.pending > 0) ||
    b.expired - a.expired ||
    a.name.localeCompare(b.name)
  );
}
