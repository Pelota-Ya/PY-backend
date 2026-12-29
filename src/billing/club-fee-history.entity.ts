import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Club } from '@/clubs/club.entity';
import type { ClubFee } from './core/fee';

/** La cuota que tenía un club hasta que cambió una cancha o un precio. La de hoy no está: se calcula. */
@Entity('club_fee_history')
export class ClubFeeHistory extends BaseEntity {
  @Column('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  @Column('jsonb')
  fee!: ClubFee;

  @Column('timestamptz')
  until!: Date;
}
