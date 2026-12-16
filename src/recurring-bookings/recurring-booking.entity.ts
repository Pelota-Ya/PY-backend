import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';

/** Turno fijo: "martes 21:00 en Cancha 1, Los del laburo". Un job crea las reservas reales de las próximas semanas. */
@Entity('recurring_bookings')
export class RecurringBooking extends BaseEntity {
  @Column('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  @Column('uuid')
  courtId!: string;

  @ManyToOne(() => Court, { onDelete: 'CASCADE' })
  @JoinColumn()
  court!: Court;

  @Column('uuid')
  customerId!: string;

  @ManyToOne(() => Customer, { onDelete: 'CASCADE' })
  @JoinColumn()
  customer!: Customer;

  /** Nombre que ve el encargado, ej. "Los del laburo". */
  @Column({ type: 'varchar', nullable: true })
  label!: string | null;

  @Column({ type: 'smallint' })
  dayOfWeek!: number;

  @Column({ type: 'smallint' })
  startMinute!: number;

  @Column({ type: 'smallint' })
  durationMinutes!: number;

  /** Qué vez de ese día en el mes le toca (1 a 5), ordenadas. [1,2,3,4,5] = todas las semanas. */
  @Column({ type: 'smallint', array: true, default: () => "'{1,2,3,4,5}'" })
  weeksOfMonth!: number[];

  /** null = usa el precio de la franja de cada fecha. */
  @Column({ type: 'int', nullable: true })
  price!: number | null;

  /** Fecha local YYYY-MM-DD desde la que rige. */
  @Column({ type: 'date' })
  startsOn!: string;

  @Column({ type: 'date', nullable: true })
  endsOn!: string | null;

  @Column({ default: true })
  active!: boolean;
}
