import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { addLocalDays, instantToLocalDate } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import type { RecordVisitDto } from './funnel.dto';
import { wantedOf } from './core/wanted';
import { VisitEvent } from './visit-event.entity';

/** Cuánto vive el detalle de las visitas. Alcanza para "mes pasado", el período más largo del admin. */
export const VISIT_RETENTION_DAYS = 90;

/**
 * Tope de eventos por club y por día (unas 500 visitas): la ruta es pública y sin él cualquiera llena la base.
 * shortcut: se cuenta en memoria, por proceso, y vuelve a cero si la API se reinicia; subirlo cuando un club se acerque a 500 visitas por día.
 */
export const MAX_EVENTS_PER_CLUB_DAY = 5000;

/** Guarda lo que hace cada visita anónima en el link del club, y lo borra a los 90 días. */
@Injectable()
export class VisitEventsService {
  private readonly logger = new Logger(VisitEventsService.name);

  private readonly counts = new Map<string, { day: string; total: number }>();

  constructor(@InjectRepository(VisitEvent) private readonly events: Repository<VisitEvent>) {}

  async record(club: Club, dto: RecordVisitDto, now = new Date()): Promise<void> {
    // shortcut: una visita que cruza la medianoche de fin de mes queda partida entre dos períodos; usar el día del primer evento si pesa.
    const day = instantToLocalDate(now, club.timezone);
    if (!this.fitsToday(club, day, dto.events.length)) return;
    await this.events
      .createQueryBuilder()
      .insert()
      .values(
        dto.events.map((e) => ({
          clubId: club.id,
          visitId: dto.visitId,
          seq: e.seq,
          day,
          device: dto.device,
          name: e.name,
          detail: e.name === 'confirm_error' ? (e.detail ?? 'other') : null,
          elapsedSeconds: e.elapsedSeconds,
          ...wantedOf(e),
        })),
      )
      .orIgnore()
      .execute();
    if (dto.events.some((e) => e.name === 'booked' || e.name === 'slot_selected'))
      await this.forgetBooked(club, dto.visitId);
  }

  /**
   * Si la visita reservó, borra el día y la hora de los horarios que eligió. Con el día de la visita, el día y la hora
   * del turno alcanzan para encontrar la reserva (en un club chico, una sola) y unir el recorrido anónimo con un nombre
   * y un celular. Así "horarios elegidos" queda como "eligió y no reservó", que es la demanda no atendida.
   * Se corre también al llegar un `slot_selected`: un envío que falló puede llegar después del `booked`.
   * Los `slot_taken` se conservan: ese turno lo reservó otra persona.
   */
  private async forgetBooked(club: Club, visitId: string): Promise<void> {
    await this.events.query(
      `UPDATE visit_events SET wanted_day = NULL, wanted_hour = NULL
       WHERE club_id = $1 AND visit_id = $2 AND name = 'slot_selected' AND wanted_day IS NOT NULL
         AND EXISTS (SELECT 1 FROM visit_events WHERE club_id = $1 AND visit_id = $2 AND name = 'booked')`,
      [club.id, visitId],
    );
  }

  private fitsToday(club: Club, day: string, amount: number): boolean {
    const saved = this.counts.get(club.id);
    const count = saved?.day === day ? saved : { day, total: 0 };
    if (count.total + amount > MAX_EVENTS_PER_CLUB_DAY) {
      if (count.total < MAX_EVENTS_PER_CLUB_DAY) this.logger.warn(`Tope diario de visitas medidas: club ${club.slug}`);
      count.total = MAX_EVENTS_PER_CLUB_DAY;
      return false;
    }
    count.total += amount;
    this.counts.set(club.id, count);
    return true;
  }

  @Cron('0 30 4 * * *')
  async cleanUpDaily() {
    try {
      const deleted = await this.deleteOld(new Date());
      if (deleted) this.logger.log(`Eventos de visitas vencidos borrados: ${deleted}`);
    } catch (e) {
      this.logger.error('Falló el borrado de visitas viejas', e as Error);
    }
  }

  async deleteOld(now: Date): Promise<number> {
    const oldest = addLocalDays(now.toISOString().slice(0, 10), -VISIT_RETENTION_DAYS);
    return (await this.events.delete({ day: LessThan(oldest) })).affected ?? 0;
  }
}
