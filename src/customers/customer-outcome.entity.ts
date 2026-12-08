import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import type { BookingSource } from '@/bookings/booking.entity';
import { Customer } from './customer.entity';

/**
 * "Vino" y "no vino" de turnos que ya no existen (se borró su cancha). El nivel de confianza se calcula con los turnos
 * que quedan MÁS estos, así borrar una cancha no desbloquea a nadie ni baja a un conocido a nuevo.
 */
@Entity('customer_outcomes')
@Index(['customerId'])
export class CustomerOutcome {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column('uuid')
  clubId!: string;

  @Column('uuid')
  customerId!: string;

  @ManyToOne(() => Customer, { onDelete: 'CASCADE' })
  @JoinColumn()
  customer!: Customer;

  @Column({ type: 'varchar' })
  outcome!: 'attended' | 'no_show';

  /** Inicio del turno: la ventana de 90 días de los "no vino" se mide con esto. */
  @Column({ type: 'timestamptz' })
  startsAt!: Date;

  /** Cuándo se marcó el "no vino" (el reseteo del club compara con esto). */
  @Column({ type: 'timestamptz', nullable: true })
  markedAt!: Date | null;

  /** Un turno web cuenta como asistencia recién vencido el plazo para marcar "no vino". */
  @Column({ type: 'varchar' })
  source!: BookingSource;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
