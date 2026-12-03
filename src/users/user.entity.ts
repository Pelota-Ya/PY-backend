import { Column, Entity } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';

export type PlatformRole = 'superadmin' | 'support' | 'sales';

/** Encargados y dueños de clubes, y el equipo de Cancha Ya (platformRole). Los jugadores NO tienen cuenta. */
@Entity('users')
export class User extends BaseEntity {
  @Column({ unique: true })
  email!: string;

  @Column()
  name!: string;

  /** Celular en E.164. Lo carga el equipo al dar de alta al dueño. */
  @Column({ type: 'varchar', nullable: true })
  phone!: string | null;

  @Column({ select: false })
  passwordHash!: string;

  /** Solo para el equipo de Cancha Ya (cancha-ya-admin). null = usuario de club. */
  @Column({ type: 'varchar', nullable: true })
  platformRole!: PlatformRole | null;

  @Column({ default: true })
  active!: boolean;
}
