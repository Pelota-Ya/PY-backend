import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { CurrentUser } from '@/auth/decorators';
import { panelBookingView } from '@/bookings/booking.views';
import { PanelBookingsService } from '@/bookings/panel-bookings.service';
import { ClubsService } from '@/clubs/clubs.service';
import { Court } from '@/courts/court.entity';
import { User } from '@/users/user.entity';
import { AgendaQueryDto, CreateManualBookingDto } from './panel.dto';

/** Panel del club. Toda ruta pasa por ClubAccessGuard (miembro del club o 404) y filtra por clubId. */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId')
export class PanelController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly bookings: PanelBookingsService,
    @InjectRepository(Court) private readonly courts: Repository<Court>,
  ) {}

  @Get()
  async club(@Param('clubId', ParseUUIDPipe) clubId: string) {
    const c = await this.clubs.getById(clubId);
    return {
      id: c.id,
      name: c.name,
      slug: c.slug,
      timezone: c.timezone,
      cancellationHours: c.cancellationHours,
      lifecycle: c.lifecycle,
    };
  }

  @Get('courts')
  async listCourts(@Param('clubId', ParseUUIDPipe) clubId: string) {
    const courts = await this.courts.find({
      where: { clubId },
      relations: { priceRules: true },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
    return courts.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      sportCode: c.sportCode,
      slotMinutes: c.slotMinutes,
      active: c.active,
      priceRules: c.priceRules
        .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startMinute - b.startMinute)
        .map((r) => ({
          id: r.id,
          dayOfWeek: r.dayOfWeek,
          startMinute: r.startMinute,
          endMinute: r.endMinute,
          price: r.price,
        })),
    }));
  }

  @Get('agenda')
  async agenda(@Param('clubId', ParseUUIDPipe) clubId: string, @Query() q: AgendaQueryDto) {
    const club = await this.clubs.getById(clubId);
    const { days, bookings, conflicts } = await this.bookings.agenda(club, q.date);
    return {
      date: q.date,
      timezone: club.timezone,
      courts: days.map(({ court, slots }) => ({
        id: court.id,
        name: court.name,
        sportCode: court.sportCode,
        slotMinutes: court.slotMinutes,
        slots: slots.map((s) => ({
          startsAt: s.startsAt.toISOString(),
          endsAt: s.endsAt.toISOString(),
          price: s.price,
          free: s.available,
        })),
      })),
      bookings: bookings.map(panelBookingView),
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

  @Post('bookings')
  async createBooking(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @CurrentUser() user: User,
    @Body() dto: CreateManualBookingDto,
  ) {
    const club = await this.clubs.getById(clubId);
    const b = await this.bookings.createManual(club, user.id, {
      ...dto,
      startsAt: new Date(dto.startsAt),
      endsAt: new Date(dto.endsAt),
    });
    return panelBookingView(b);
  }

  @Post('bookings/:bookingId/cancel')
  async cancelBooking(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
  ) {
    const club = await this.clubs.getById(clubId);
    return panelBookingView(await this.bookings.cancel(club, bookingId));
  }
}
