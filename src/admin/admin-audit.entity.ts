import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, type EntityManager } from 'typeorm';

export type AuditAction =
  | 'login_ok'
  | 'login_failed'
  | 'password_ok'
  | 'two_factor_enabled'
  | 'two_factor_failed'
  | 'two_factor_reset'
  | 'backup_code_used'
  | 'sessions_revoked'
  | 'club_created'
  | 'club_updated'
  | 'club_lifecycle'
  | 'club_owner_added'
  | 'password_link_created'
  | 'password_link_used'
  | 'court_created'
  | 'court_updated'
  // Desde el panel: el dueño suma o quita encargados.
  | 'staff_invited'
  | 'staff_link_created'
  | 'staff_removed'
  | 'staff_stats_access'
  // Desde el panel: el dueño borra una cancha con todos sus turnos (no hay vuelta atrás).
  | 'court_deleted'
  // Cobro a los clubes (billing).
  | 'trial_set'
  | 'payment_registered'
  | 'payment_voided'
  | 'fee_adjusted'
  | 'fee_adjustment_removed';

/** Registro de lo que hace el equipo desde el admin y de los cambios de acceso a un club. Solo se agrega: nunca se edita ni se borra. */
@Entity('admin_audit_log')
export class AdminAudit {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @Column({ type: 'uuid', nullable: true })
  actorUserId!: string | null;

  @Column({ type: 'uuid', nullable: true })
  clubId!: string | null;

  @Column({ type: 'varchar' })
  action!: AuditAction;

  @Column({ type: 'varchar', nullable: true })
  reason!: string | null;

  /** Antes y después, o los datos del alta. Nunca contraseñas. */
  @Column({ type: 'jsonb', default: {} })
  detail!: Record<string, unknown>;

  @Column({ type: 'varchar', nullable: true })
  ip!: string | null;
}

/** Quién está haciendo la acción. */
export interface Actor {
  userId: string;
  ip: string;
}

/** Usar el `em` de la MISMA transacción del cambio: si la auditoría falla, la acción falla. */
export async function audit(
  em: EntityManager,
  actor: Actor,
  entry: { action: AuditAction; clubId: string | null; reason?: string; detail: object },
): Promise<void> {
  await em.insert(AdminAudit, {
    actorUserId: actor.userId,
    ip: actor.ip,
    action: entry.action,
    clubId: entry.clubId,
    reason: entry.reason ?? null,
    detail: entry.detail as never,
  });
}
