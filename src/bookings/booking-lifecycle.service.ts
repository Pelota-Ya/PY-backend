import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { APPROVAL_DEADLINE_HOURS, Booking } from './booking.entity';

export interface LifecycleResult {
  /** Turnos confirmados que ya terminaron → completed (cuentan para que el cliente pase a "conocido"). */
  completed: number;
  /** Pendientes que el club no aprobó a tiempo → cancelled por el sistema (el horario se libera). */
  expired: number;
}

/** Estados después del turno. Idempotente: correrlo dos veces no cambia nada la segunda. */
@Injectable()
export class BookingLifecycleService {
  private readonly logger = new Logger(BookingLifecycleService.name);

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  @Cron('*/15 * * * *')
  async tick() {
    try {
      const r = await this.run(new Date());
      if (r.completed || r.expired)
        this.logger.log(`Turnos completados: ${r.completed} · pendientes vencidos: ${r.expired}`);
    } catch (e) {
      this.logger.error('Falló el job de estados de reservas', e as Error);
    }
  }

  async run(now: Date): Promise<LifecycleResult> {
    const completed = await this.ds
      .createQueryBuilder()
      .update(Booking)
      .set({ status: 'completed' })
      .where(`status = 'confirmed' AND kind = 'booking' AND ends_at <= :now`, { now })
      .execute();

    const deadline = new Date(now.getTime() + APPROVAL_DEADLINE_HOURS * 3600_000);
    const expired = await this.ds
      .createQueryBuilder()
      .update(Booking)
      .set({ status: 'cancelled', cancelledAt: now, cancelledBy: 'system', cancelReason: 'approval_expired' })
      .where(`status = 'pending_approval' AND starts_at <= :deadline`, { deadline })
      .execute();

    return { completed: completed.affected ?? 0, expired: expired.affected ?? 0 };
  }
}
