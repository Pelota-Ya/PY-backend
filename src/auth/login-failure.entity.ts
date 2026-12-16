import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** Intento de login fallido. Por email y no por usuario: si solo se bloquearan los que existen, revelaría cuáles son. */
@Entity('login_failures')
@Index('login_failures_email_idx', ['email', 'createdAt'])
export class LoginFailure {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** En minúsculas (lower de Postgres, igual que la búsqueda del usuario). */
  @Column()
  email!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
