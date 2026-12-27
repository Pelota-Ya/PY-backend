import { Column, Entity } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import type { ProvinceCode } from './provinces';

export type ClubLifecycle = 'lead' | 'onboarding' | 'pilot' | 'active' | 'suspended' | 'churned';

@Entity('clubs')
export class Club extends BaseEntity {
  @Column()
  name!: string;

  /** Link público: pelotaya.com.ar/<slug>. */
  @Column({ unique: true })
  slug!: string;

  @Column()
  address!: string;

  @Column()
  city!: string;

  /** Null: club anterior a este dato, todavía sin cargar. */
  @Column({ type: 'varchar', nullable: true })
  province!: ProvinceCode | null;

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

  /** Tope de reservas web activas de un número que nunca jugó en el club. */
  @Column({ type: 'int', default: 2 })
  maxActiveBookingsNew!: number;

  /** Tope de reservas web activas de un número que ya jugó (sin "no vino" después). */
  @Column({ type: 'int', default: 7 })
  maxActiveBookingsKnown!: number;

  /** Las reservas web de números nuevos quedan pendientes hasta que el club las aprueba. */
  @Column({ type: 'boolean', default: false })
  requireApprovalForNew!: boolean;

  /** El jugador elige la cancha al reservar por la web. Si no, la API asigna la primera libre (por orden). */
  @Column({ type: 'boolean', default: false })
  playersChooseCourt!: boolean;

  /** Alerta de ráfaga: cuántas reservas web de números nuevos… */
  @Column({ type: 'int', default: 4 })
  burstThreshold!: number;

  /** …en cuántos minutos. */
  @Column({ type: 'int', default: 30 })
  burstWindowMinutes!: number;

  /** El encargado dijo "Está todo bien": las reservas anteriores no cuentan para la alerta. */
  @Column({ type: 'timestamptz', nullable: true })
  burstAckAt!: Date | null;

  /** Notas internas del equipo (visitas, acuerdos). Nunca salen por rutas públicas ni del panel. */
  @Column({ type: 'text', nullable: true, select: false })
  notes!: string | null;

  @Column({ type: 'varchar', default: 'onboarding' })
  lifecycle!: ClubLifecycle;

  /** Último día de la prueba gratis (YYYY-MM-DD, día local del club). Null: todavía no se cargó. */
  @Column({ type: 'date', nullable: true })
  trialEndsOn!: string | null;

  /** Desde cuándo se anotan los cobros: los turnos de antes no figuran como deuda. */
  @Column({ type: 'timestamptz', default: () => 'now()' })
  paymentsSince!: Date;
}
