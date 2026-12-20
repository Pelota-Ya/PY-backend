import { Controller, Get, Query } from '@nestjs/common';
import { AdminArea } from '@/auth/platform-role.guard';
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
}
