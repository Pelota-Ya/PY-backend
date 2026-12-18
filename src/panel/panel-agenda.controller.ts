import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { type AgendaDay, PanelAgendaService } from '@/bookings/panel-agenda.service';
import { PanelBookingViewsService } from '@/bookings/panel-booking-views.service';
import type { Club } from '@/clubs/club.entity';
import { ClubsService } from '@/clubs/clubs.service';
import { AgendaMonthQueryDto, AgendaQueryDto } from './panel.dto';

/**
 * Agenda del club por día, semana y mes. Cualquier encargado (dueño o staff). Pasa por ClubAccessGuard (miembro del
 * club o 404) y todo filtra por clubId.
 */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId/agenda')
export class PanelAgendaController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly agenda: PanelAgendaService,
    private readonly views: PanelBookingViewsService,
  ) {}

  @Get()
  async day(@Param('clubId', ParseUUIDPipe) clubId: string, @Query() q: AgendaQueryDto) {
    const club = await this.clubs.getById(clubId);
    const [day] = await this.dayViews(club, [await this.agenda.day(club, q.date)]);
    return { ...day, timezone: club.timezone };
  }

  /** Semana de lunes a domingo que contiene `date`: cada día con la misma forma que la agenda del día. */
  @Get('week')
  async week(@Param('clubId', ParseUUIDPipe) clubId: string, @Query() q: AgendaQueryDto) {
    const club = await this.clubs.getById(clubId);
    const { from, to, days } = await this.agenda.week(club, q.date);
    return { from, to, timezone: club.timezone, days: await this.dayViews(club, days) };
  }

  /** Cuántos turnos y huecos libres tiene cada día del mes. */
  @Get('month')
  async month(@Param('clubId', ParseUUIDPipe) clubId: string, @Query() q: AgendaMonthQueryDto) {
    const club = await this.clubs.getById(clubId);
    return { month: q.month, timezone: club.timezone, days: await this.agenda.month(club, q.month) };
  }

  /** Los días como los ve el panel. El nivel de los clientes se calcula una sola vez para todos los días. */
  private async dayViews(club: Club, days: AgendaDay[]) {
    const all = await this.views.of(
      club,
      days.flatMap((d) => d.bookings),
    );
    let offset = 0;
    return days.map((d) => {
      const bookings = all.slice(offset, (offset += d.bookings.length));
      return this.dayView(d, bookings);
    });
  }

  private dayView(
    { date, courts, conflicts }: AgendaDay,
    bookings: Awaited<ReturnType<PanelBookingViewsService['of']>>,
  ) {
    return {
      date,
      courts: courts.map(({ court, slots }) => ({
        id: court.id,
        name: court.name,
        sportCode: court.sportCode,
        slotMinutes: court.slotMinutes,
        autoStart: court.autoStart,
        slots: slots.map((s) => ({
          startsAt: s.startsAt.toISOString(),
          endsAt: s.endsAt.toISOString(),
          price: s.price,
          free: s.available,
        })),
      })),
      bookings,
      /** Fechas de turnos fijos que no se pudieron agendar (chocan con otra reserva o un bloqueo). */
      recurringConflicts: conflicts.map((x) => ({
        id: x.id,
        recurringBookingId: x.recurringBookingId,
        courtId: x.recurringBooking.courtId,
        startsAt: x.startsAt.toISOString(),
        label: x.recurringBooking.label,
        customerName: x.recurringBooking.customer.name,
      })),
    };
  }
}
