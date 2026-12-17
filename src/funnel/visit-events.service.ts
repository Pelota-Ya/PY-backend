import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { addLocalDays, instantToLocalDate } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import type { RecordVisitDto } from './funnel.dto';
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
        })),
      )
      .orIgnore()
      .execute();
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
