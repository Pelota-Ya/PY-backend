import { Column, Entity } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';

/** Cuenta opcional del jugador. No da acceso al panel ni al admin, y reservar sin cuenta sigue funcionando. */
@Entity('players')
export class Player extends BaseEntity {
  /** Siempre en minúsculas (lo exige un CHECK). */
  @Column({ unique: true })
  email!: string;

  /** Vacío si el nombre de Google no sirve como nombre de persona: lo completa al reservar. */
  @Column()
  name!: string;

  @Column({ name: 'phone_e164', type: 'varchar', nullable: true })
  phoneE164!: string | null;

  /** Id de la cuenta de Google (`sub`): no cambia aunque la persona cambie de email. */
  @Column({ type: 'varchar', nullable: true, unique: true })
  googleSub!: string | null;

  /** null = entra solo con Google. */
  @Column({ type: 'varchar', nullable: true, select: false })
  passwordHash!: string | null;

  /** Al subirla, las sesiones anteriores dejan de valer. */
  @Column({ type: 'int', default: 0 })
  sessionVersion!: number;
}
