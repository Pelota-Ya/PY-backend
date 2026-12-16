import { Column, Entity, PrimaryColumn } from 'typeorm';

/** Sesión cerrada con "Cerrar sesión". Se guarda hasta que el token vence solo. */
@Entity('revoked_sessions')
export class RevokedSession {
  /** El `jti` del token. */
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;
}
