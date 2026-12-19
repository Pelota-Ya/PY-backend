import { Column, Entity } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';

export type PlatformRole = 'superadmin' | 'support' | 'sales';

/** Encargados y dueños de clubes, y el equipo de Pelota Ya (platformRole). Los jugadores tienen su cuenta aparte (Player). */
@Entity('users')
export class User extends BaseEntity {
  @Column({ unique: true })
  email!: string;

  @Column()
  name!: string;

  /** Celular en E.164. Lo carga el equipo al dar de alta al dueño. */
  @Column({ type: 'varchar', nullable: true })
  phone!: string | null;

  /** null = todavía no eligió contraseña (se la crea con el link): no puede entrar con ninguna. */
  @Column({ type: 'varchar', nullable: true, select: false })
  passwordHash!: string | null;

  /** sha256 del único link de contraseña vivo; nunca el link en sí. */
  @Column({ type: 'text', nullable: true, select: false })
  passwordLinkHash!: string | null;

  @Column({ type: 'timestamptz', nullable: true, select: false })
  passwordLinkExpiresAt!: Date | null;

  /** Solo para el equipo de Pelota Ya (pelota-ya-admin). null = usuario de club. */
  @Column({ type: 'varchar', nullable: true })
  platformRole!: PlatformRole | null;

  @Column({ default: true })
  active!: boolean;

  /** Secreto del 2FA del admin, cifrado (totp-crypto). Puede existir sin activar: configuración a medio hacer. */
  @Column({ type: 'text', nullable: true, select: false })
  totpSecret!: string | null;

  /** null = todavía no configuró la app de autenticación. */
  @Column({ type: 'timestamptz', nullable: true })
  totpEnabledAt!: Date | null;

  /** Último paso de 30 s usado: el mismo código no sirve dos veces. */
  @Column({
    type: 'bigint',
    nullable: true,
    select: false,
    transformer: { to: (v: number | null) => v, from: (v: string | null) => (v === null ? null : Number(v)) },
  })
  totpLastStep!: number | null;

  /** Hashes de los códigos de respaldo que quedan sin usar. */
  @Column({ type: 'text', array: true, default: () => "'{}'", select: false })
  totpBackupCodes!: string[];

  /** Sube con "Cerrar todas las sesiones": las sesiones del admin con otra versión dejan de valer. */
  @Column({ type: 'int', default: 0 })
  sessionVersion!: number;
}
