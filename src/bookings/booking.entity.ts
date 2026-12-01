import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';

export type BookingStatus = 'confirmed' | 'cancelled' | 'no_show' | 'completed';
export type BookingKind = 'booking' | 'block';
export type BookingSource = 'web' | 'manual' | 'recurring';

/** Estados que ocupan la cancha (los mismos que usa la exclusion constraint). */
export const ACTIVE_STATUSES: BookingStatus[] = ['confirmed'];

/**
 * Tabla central: reservas web, manuales, de turnos fijos y bloqueos.
 * Invariante: dos reservas activas de la misma cancha nunca se pisan (constraint bookings_no_overlap).
 */
@Entity('bookings')
export class Booking extends BaseEntity {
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

  @Column({ type: 'uuid', nullable: true })
  customerId!: string | null;

  @ManyToOne(() => Customer, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn()
  customer!: Customer | null;

  @Column({ type: 'timestamptz' })
  startsAt!: Date;

  @Column({ type: 'timestamptz' })
  endsAt!: Date;

  /** Precio congelado al reservar (pesos enteros). null en bloqueos. */
  @Column({ type: 'int', nullable: true })
  price!: number | null;

  @Column({ type: 'varchar', default: 'confirmed' })
  status!: BookingStatus;

  @Column({ type: 'varchar', default: 'booking' })
  kind!: BookingKind;

  @Column({ type: 'varchar' })
  source!: BookingSource;

  /** Código corto para decir por teléfono, ej. LA-4F2K. */
  @Column({ type: 'varchar', nullable: true })
  code!: string | null;

  /** sha256 del token del link de gestión (el token en claro solo lo ve el jugador). */
  @Column({ type: 'varchar', nullable: true, select: false })
  manageTokenHash!: string | null;

  /** Motivo de un bloqueo (lluvia, mantenimiento, torneo…). */
  @Column({ type: 'varchar', nullable: true })
  blockReason!: string | null;

  @Column({ type: 'uuid', nullable: true })
  recurringBookingId!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @Column({ type: 'varchar', nullable: true })
  cancelledBy!: 'customer' | 'club' | 'system' | null;

  @Column({ type: 'uuid', nullable: true })
  createdByUserId!: string | null;
}
