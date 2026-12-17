import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Club } from '@/clubs/club.entity';

export type PaymentMethod = 'transfer' | 'mercadopago' | 'cash';

/** Un mes de Pelota Ya pagado por el club, cargado a mano por el equipo. Un error se anula, no se borra. */
@Entity('club_payments')
export class ClubPayment extends BaseEntity {
  @Column('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  /** Pesos enteros: lo que llegó de verdad, que puede no ser el precio de lista. */
  @Column('integer')
  amount!: number;

  @Column('varchar')
  method!: PaymentMethod;

  /** YYYY-MM-DD. */
  @Column('date')
  paidOn!: string;

  /** Cubre desde period_from (incluido) hasta period_to (excluido), días locales del club. */
  @Column('date')
  periodFrom!: string;

  @Column('date')
  periodTo!: string;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  voidedAt!: Date | null;

  @Column({ type: 'text', nullable: true })
  voidReason!: string | null;
}
