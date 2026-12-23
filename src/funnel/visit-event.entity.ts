import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Club } from '@/clubs/club.entity';
import type { ConfirmError, Device, VisitEventName } from './core/events';

/**
 * Un toque o una pantalla de una visita anónima. La clave hace que un reintento no cuente dos veces.
 * No extiende BaseEntity a propósito: `created_at` guardaría la hora exacta y haría fácil cruzarla con una reserva.
 */
@Entity('visit_events')
export class VisitEvent {
  @PrimaryColumn('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  @PrimaryColumn('uuid')
  visitId!: string;

  @PrimaryColumn('smallint')
  seq!: number;

  /** Día local del club, YYYY-MM-DD. */
  @Column('date')
  day!: string;

  @Column('varchar')
  device!: Device;

  @Column('varchar')
  name!: VisitEventName;

  @Column({ type: 'varchar', nullable: true })
  detail!: ConfirmError | null;

  @Column('integer')
  elapsedSeconds!: number;

  /** Día de la semana del turno que buscaba (0 = domingo). Solo en `no_slots`, `slot_selected` y un `slot_taken`. */
  @Column({ type: 'smallint', nullable: true })
  wantedDay!: number | null;

  /**
   * Hora local (0–23) del turno que buscaba. Solo en `slot_selected` y un `slot_taken`. Nunca la fecha, y en un
   * `slot_selected` se borra si la visita reservó (VisitEventsService.forgetBooked).
   */
  @Column({ type: 'smallint', nullable: true })
  wantedHour!: number | null;
}
