import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { Customer } from '@/customers/customer.entity';

export type BookingStatus = 'confirmed' | 'pending_approval' | 'cancelled' | 'no_show' | 'completed';
export type BookingKind = 'booking' | 'block';
export type BookingSource = 'web' | 'manual' | 'recurring';

/** Estados que ocupan la cancha (los mismos que usa la exclusion constraint). */
export const ACTIVE_STATUSES: BookingStatus[] = ['confirmed', 'pending_approval'];

/** Nivel de confianza del cliente al momento de reservar (foto: no cambia si después sube o baja). */
export type CustomerTierSnapshot = 'new' | 'known' | 'trusted';

/** Una reserva pendiente que el club no aprobó hasta estas horas antes del turno se cancela sola. */
export const APPROVAL_DEADLINE_HOURS = 2;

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

  /** Cuenta del jugador que reservó por la web ("Mis turnos"). null si reservó sin cuenta. */
  @Column({ type: 'uuid', nullable: true })
  playerId!: string | null;

  @Column({ type: 'timestamptz' })
  startsAt!: Date;

  @Column({ type: 'timestamptz' })
  endsAt!: Date;

  /** Precio congelado al reservar (pesos enteros). null en bloqueos. */
  @Column({ type: 'int', nullable: true })
  price!: number | null;

  /** Cuántos juegan, para dividir el precio. null = lo normal del deporte. */
  @Column({ type: 'int', nullable: true })
  players!: number | null;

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

  /** Bloqueos cargados juntos ("Bloquear varios": varias canchas o días). Se quitan todos de una vez. */
  @Column({ type: 'uuid', nullable: true })
  blockGroupId!: string | null;

  @Column({ type: 'uuid', nullable: true })
  recurringBookingId!: string | null;

  /**
   * Qué fecha (local) del turno fijo es esta reserva. Junto con `recurringBookingId` la identifica aunque se mueva de
   * hora o de cancha. null si no es de un turno fijo.
   */
  @Column({ type: 'date', nullable: true })
  occurrenceDate!: string | null;

  /** El encargado cambió solo esta fecha (hora, duración o cancha): editar el turno fijo no la toca. */
  @Column({ default: false })
  occurrenceMoved!: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @Column({ type: 'varchar', nullable: true })
  cancelledBy!: 'customer' | 'club' | 'system' | null;

  /** Qué encargado la canceló o rechazó. null si no fue el club, si es de antes de que se guardara o si se borró el usuario. */
  @Column({ type: 'uuid', nullable: true })
  cancelledByUserId!: string | null;

  @Column({ type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  /** Último cambio de día, hora o cancha desde el panel ("Cambiar día, hora o cancha" o "Cambiar solo esta fecha"). */
  @Column({ type: 'timestamptz', nullable: true })
  movedAt!: Date | null;

  /** Quién hizo ese cambio. null si nunca se cambió o si se borró el usuario. */
  @Column({ type: 'uuid', nullable: true })
  movedByUserId!: string | null;

  /** Solo reservas web. Lo usan la marca "Nuevo" de la agenda y la alerta de ráfaga. */
  @Column({ type: 'varchar', nullable: true })
  customerTier!: CustomerTierSnapshot | null;

  /**
   * Nombre que escribió quien reservó por la web. El cliente se identifica por teléfono y su nombre guardado no se
   * pisa desde la web: este es el que se muestra al jugador (nunca el guardado) y el panel avisa si no coinciden.
   */
  @Column({ type: 'varchar', nullable: true })
  submittedName!: string | null;

  /** Cuándo marcó el club "no vino" (el desbloqueo compara contra esto, no contra el horario del turno). */
  @Column({ type: 'timestamptz', nullable: true })
  noShowAt!: Date | null;

  /**
   * Hora real en que empezaron a jugar (el encargado tocó "Empezó"). Informativa: el turno sigue ocupando
   * [startsAt, endsAt) y el contador del panel dura endsAt − startsAt desde acá. Con valor, ya no se marca "no vino".
   */
  @Column({ type: 'timestamptz', nullable: true })
  startedAt!: Date | null;

  /** Hora en que el encargado tocó "Terminó": el panel deja de mostrar el contador. Informativa, como startedAt. */
  @Column({ type: 'timestamptz', nullable: true })
  endedAt!: Date | null;

  @Column({ type: 'varchar', nullable: true })
  cancelReason!: 'approval_expired' | null;

  @Column({ type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  approvedByUserId!: string | null;

  /**
   * El jugador pidió este horario todas las semanas al reservar por la web. `approved`: el club lo hizo turno fijo
   * (esta reserva es su primera fecha). `pending` solo existe mientras la reserva está activa: cuando deja de estarlo,
   * el trigger `bookings_clear_stale_recurring_request` lo pasa a null (migración ClearStaleRecurringRequests).
   */
  @Column({ type: 'varchar', nullable: true })
  recurringRequest!: RecurringRequestStatus | null;

  /** Clave del alta manual del panel: el mismo pedido repetido devuelve esta reserva (índice único por club). */
  @Column({ type: 'uuid', nullable: true, select: false })
  idempotencyKey!: string | null;
}

export type RecurringRequestStatus = 'pending' | 'approved' | 'rejected';
