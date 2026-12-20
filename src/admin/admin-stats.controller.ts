import { Controller, Get, Query } from '@nestjs/common';
import { AdminArea } from '@/auth/platform-role.guard';
import { WeeklyBookingsDto } from './admin-stats.dto';
import { AdminWeeklyService } from './admin-weekly.service';

/** Números de toda la plataforma para el Inicio. Los lee todo el equipo. */
@AdminArea()
@Controller('admin/stats')
export class AdminStatsController {
  constructor(private readonly weekly: AdminWeeklyService) {}

  /** Turnos jugados de las últimas 12 semanas, por origen. Todos los clubes, o uno con `clubId`. */
  @Get('weekly')
  weeklyBookings(@Query() q: WeeklyBookingsDto) {
    return this.weekly.bookings(q.clubId);
  }
}
