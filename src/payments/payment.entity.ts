import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { Booking } from '@/bookings/booking.entity';
import { BaseEntity } from '@/common/base.entity';

export const TURN_PAYMENT_METHODS = ['cash', 'transfer'] as const;
export type TurnPaymentMethod = (typeof TURN_PAYMENT_METHODS)[number];

/** Plata que le dieron al club por un turno (no confundir con `club_payments`: lo que el club le paga a Pelota Ya). */
@Entity('payments')
export class Payment extends BaseEntity {
  @Column('uuid')
  bookingId!: string;

  @ManyToOne(() => Booking, { onDelete: 'CASCADE' })
  @JoinColumn()
  booking!: Booking;

  /** Pesos enteros: lo que dieron de verdad. */
  @Column('integer')
  amount!: number;

  @Column('varchar')
  method!: TurnPaymentMethod;

  /** Por cuántos jugadores es. */
  @Column('integer')
  players!: number;

  @Column({ type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  /** Anulado: no suma, pero queda en el historial. */
  @Column({ type: 'timestamptz', nullable: true })
  voidedAt!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  voidedByUserId!: string | null;
}
