import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { Club, type ClubLifecycle } from '@/clubs/club.entity';
import { ClubStatsService } from '@/stats/club-stats.service';
import type { StatsPeriod } from '@/stats/core/periods';
import { type PeriodStats, quietSlots } from '@/stats/core/stats';

/** Los clubes que usan Pelota Ya de verdad: los demás todavía no cargaron la agenda o ya no la usan. */
const MEASURED: ClubLifecycle[] = ['pilot', 'active'];
/** Tope de la lista (máximo del admin). Cada club son dos lecturas de su agenda: con más clubes, cachear o paginar. */
export const MAX_OCCUPANCY_CLUBS = 100;

/** Ocupación de un período sin datos personales ni plata: lo que necesita la lista del admin. */
const summary = (s: PeriodStats) => ({
  from: s.from,
  to: s.to,
  openSlots: s.openSlots,
  bookedSlots: s.bookedSlots,
  occupancy: s.occupancy,
});

/**
 * Ocupación de cada club (turnos vendidos / turnos ofrecidos), con el mismo cálculo que el resumen del panel: así el
 * número que ve el equipo es el mismo que ve el dueño. Va del más lleno al más vacío; los que no ofrecieron ningún turno
 * en el período (sin franjas o sin canchas activas), al final.
 */
@Injectable()
export class AdminOccupancyService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly stats: ClubStatsService,
  ) {}

  async list(period: StatsPeriod, now = new Date()) {
    const clubs = await this.ds.getRepository(Club).find({
      where: { lifecycle: In(MEASURED) },
      order: { name: 'ASC' },
      take: MAX_OCCUPANCY_CLUBS,
    });
    const items = [];
    // En serie: cada club abre su agenda de dos períodos; en paralelo con muchos clubes se acaban las conexiones.
    for (const club of clubs) {
      const { current, previous } = await this.stats.stats(club, period, undefined, now);
      items.push({
        id: club.id,
        name: club.name,
        slug: club.slug,
        lifecycle: club.lifecycle,
        current: summary(current),
        previous: summary(previous),
        courts: current.courts.map(({ id, name, sportCode, openSlots, bookedSlots, occupancy }) => ({
          id,
          name,
          sportCode,
          openSlots,
          bookedSlots,
          occupancy,
        })),
        busiestSlots: current.topSlots.slice(0, 3),
        quietestSlots: quietSlots(current.heatmap),
      });
    }
    items.sort(
      (a, b) =>
        Number(b.current.openSlots > 0) - Number(a.current.openSlots > 0) ||
        b.current.occupancy - a.current.occupancy ||
        a.name.localeCompare(b.name),
    );
    return { period, clubs: items };
  }
}
