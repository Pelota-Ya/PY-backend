import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Court } from './court.entity';

/**
 * Franja horaria: define cuándo abre la cancha Y cuánto cuesta. Fuera de las franjas, está cerrada.
 * Minutos locales desde las 00:00 (0–1440). endMinute <= startMinute = cruza la medianoche.
 */
@Entity('price_rules')
export class PriceRule extends BaseEntity {
  @Column('uuid')
  courtId!: string;

  @ManyToOne(() => Court, (c) => c.priceRules, { onDelete: 'CASCADE' })
  @JoinColumn()
  court!: Court;

  /** 0 = domingo … 6 = sábado. */
  @Column({ type: 'smallint' })
  dayOfWeek!: number;

  @Column({ type: 'smallint' })
  startMinute!: number;

  @Column({ type: 'smallint' })
  endMinute!: number;

  /** Pesos enteros, sin centavos. */
  @Column({ type: 'int' })
  price!: number;
}
