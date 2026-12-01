import { Column, Entity } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';

export type ClubLifecycle = 'lead' | 'onboarding' | 'pilot' | 'active' | 'suspended' | 'churned';

@Entity('clubs')
export class Club extends BaseEntity {
  @Column()
  name!: string;

  /** Link público: canchaya.com.ar/<slug>. */
  @Column({ unique: true })
  slug!: string;

  @Column()
  address!: string;

  @Column()
  city!: string;

  /** Teléfono / WhatsApp del club, para que el jugador pueda escribir. */
  @Column({ type: 'varchar', nullable: true })
  phone!: string | null;

  @Column({ type: 'double precision', nullable: true })
  lat!: number | null;

  @Column({ type: 'double precision', nullable: true })
  lng!: number | null;

  @Column({ default: 'America/Argentina/Buenos_Aires' })
  timezone!: string;

  /** Horas antes del turno hasta las que el jugador puede cancelar solo. */
  @Column({ type: 'int', default: 3 })
  cancellationHours!: number;

  /** Cuántos días hacia adelante se puede reservar. */
  @Column({ type: 'int', default: 14 })
  bookingWindowDays!: number;

  /** Anticipación mínima para reservar online (minutos). */
  @Column({ type: 'int', default: 30 })
  minLeadMinutes!: number;

  /** Tope de reservas futuras activas por teléfono (anti-abuso). */
  @Column({ type: 'int', default: 3 })
  maxActiveBookingsPerPhone!: number;

  @Column({ type: 'varchar', default: 'onboarding' })
  lifecycle!: ClubLifecycle;
}
