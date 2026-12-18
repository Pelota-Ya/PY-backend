import { Column, Entity, JoinColumn, ManyToOne, OneToMany } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Club } from '@/clubs/club.entity';
import { PriceRule } from './price-rule.entity';
import { Sport } from './sport.entity';

@Entity('courts')
export class Court extends BaseEntity {
  @Column('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  @Column()
  name!: string;

  /** Ej: "Sintético · techada". */
  @Column({ type: 'varchar', nullable: true })
  description!: string | null;

  @Column()
  sportCode!: string;

  @ManyToOne(() => Sport)
  @JoinColumn({ name: 'sport_code' })
  sport!: Sport;

  /** Duración del turno: 60, 90, 120… */
  @Column({ type: 'int' })
  slotMinutes!: number;

  @Column({ default: true })
  active!: boolean;

  /** El contador del panel arranca (y termina) solo a la hora del turno, sin marcar "Empezó". No se guarda en la reserva. */
  @Column({ default: false })
  autoStart!: boolean;

  @Column({ type: 'int', default: 0 })
  sortOrder!: number;

  @OneToMany(() => PriceRule, (r) => r.court)
  priceRules!: PriceRule[];
}
