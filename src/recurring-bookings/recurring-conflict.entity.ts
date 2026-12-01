import { Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { RecurringBooking } from './recurring-booking.entity';

/**
 * Una fecha de un turno fijo que no se pudo agendar porque ya había otra reserva o un bloqueo.
 * No se pisa nada: queda acá para que el encargado lo vea en la agenda y lo resuelva.
 */
@Entity('recurring_conflicts')
@Unique(['recurringBookingId', 'startsAt'])
export class RecurringConflict extends BaseEntity {
  @Column('uuid')
  clubId!: string;

  @Column('uuid')
  recurringBookingId!: string;

  @ManyToOne(() => RecurringBooking, { onDelete: 'CASCADE' })
  @JoinColumn()
  recurringBooking!: RecurringBooking;

  @Column({ type: 'timestamptz' })
  startsAt!: Date;

  @Column({ default: false })
  resolved!: boolean;
}
