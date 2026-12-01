import { Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Club } from '@/clubs/club.entity';

/** Jugador sin cuenta. Su identidad es el teléfono normalizado, por club. */
@Entity('customers')
@Unique(['clubId', 'phoneE164'])
export class Customer extends BaseEntity {
  @Column('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  @Column()
  name!: string;

  @Column({ name: 'phone_e164' })
  phoneE164!: string;

  /** Marca manual del club. Pisa el nivel calculado. Solo afecta reservas web. */
  @Column({ type: 'varchar', nullable: true })
  trustOverride!: 'trusted' | 'blocked' | null;

  /** Los "no vino" anteriores a esta fecha no cuentan (el club lo desbloqueó o lo reseteó). */
  @Column({ type: 'timestamptz', nullable: true })
  strikesClearedAt!: Date | null;

  /** Auditoría de la marca manual: quién y cuándo. */
  @Column({ type: 'timestamptz', nullable: true })
  trustUpdatedAt!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  trustUpdatedByUserId!: string | null;
}
