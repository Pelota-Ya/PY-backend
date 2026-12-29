import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Club } from '@/clubs/club.entity';

/** Monto puesto a mano por el equipo para UN mes de un club. El mes siguiente vuelve al cálculo automático. */
@Entity('club_fee_adjustments')
export class ClubFeeAdjustment extends BaseEntity {
  @Column('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  /** Primer día del mes que se cobra (YYYY-MM-DD). null: el club todavía no tiene prueba ni pagos cargados. */
  @Column({ type: 'date', nullable: true })
  periodFrom!: string | null;

  @Column('integer')
  amount!: number;

  @Column('text')
  reason!: string;

  @Column({ type: 'uuid', nullable: true })
  createdByUserId!: string | null;
}
