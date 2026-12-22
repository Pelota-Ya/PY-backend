import { Controller, Get, Query } from '@nestjs/common';
import { AdminArea } from '@/auth/platform-role.guard';
import { AdminApprovalsService } from './admin-approvals.service';
import { AdminCancellationsService } from './admin-cancellations.service';
import { AdminDemandService } from './admin-demand.service';
import { AdminOccupancyService } from './admin-occupancy.service';
import { OccupancyDto, WeeklyBookingsDto } from './admin-stats.dto';
import { AdminWeeklyService } from './admin-weekly.service';

/** Números de toda la plataforma para el Inicio. Los lee todo el equipo. */
@AdminArea()
@Controller('admin/stats')
export class AdminStatsController {
  constructor(
    private readonly weekly: AdminWeeklyService,
    private readonly occupancy: AdminOccupancyService,
    private readonly approvals: AdminApprovalsService,
    private readonly demand: AdminDemandService,
    private readonly cancellations: AdminCancellationsService,
  ) {}

  /** Turnos jugados de las últimas 12 semanas, por origen. Todos los clubes, o uno con `clubId`. */
  @Get('weekly')
  weeklyBookings(@Query() q: WeeklyBookingsDto) {
    return this.weekly.bookings(q.clubId);
  }

  /** Ocupación de los clubes en piloto o activos: turnos vendidos sobre turnos ofrecidos, contra el período anterior. */
  @Get('occupancy')
  occupancyByClub(@Query() q: OccupancyDto) {
    return this.occupancy.list(q.period ?? 'last_4_weeks');
  }

  /**
   * Reservas que los clubes tienen que aprobar: aprobadas y vencidas de los últimos 30 días, tiempo de respuesta y
   * pendientes de ahora. Solo los clubes en piloto o activos que tuvieron alguna.
   */
  @Get('approvals')
  approvalsByClub() {
    return this.approvals.list();
  }

  /**
   * Demanda no atendida de los clubes en piloto o activos: días llenos, turnos que se ocuparon al confirmar y visitas
   * que vieron horarios y se fueron, con el día y la hora buscados.
   */
  @Get('demand')
  demandByClub(@Query() q: OccupancyDto) {
    return this.demand.list(q.period ?? 'last_4_weeks');
  }

  /**
   * Cancelaciones (por quién canceló y las tardías) y faltazos de los clubes en piloto o activos, por los turnos del
   * período que ya empezaron.
   */
  @Get('cancellations')
  cancellationsByClub(@Query() q: OccupancyDto) {
    return this.cancellations.list(q.period ?? 'last_4_weeks');
  }
}
