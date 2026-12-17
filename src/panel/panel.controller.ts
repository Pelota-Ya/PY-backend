import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { CurrentUser } from '@/auth/decorators';
import { BookingMoverService } from '@/bookings/booking-mover.service';
import { BookingOutcomesService } from '@/bookings/booking-outcomes.service';
import { PanelBookingViewsService } from '@/bookings/panel-booking-views.service';
import { PanelBookingsService } from '@/bookings/panel-bookings.service';
import { ClubsService, webBookingSettingsOf } from '@/clubs/clubs.service';
import { User } from '@/users/user.entity';
import { CreateManualBookingDto, MoveBookingDto, StartBookingDto } from './panel.dto';

/** Panel del club. Toda ruta pasa por ClubAccessGuard (miembro del club o 404) y filtra por clubId. */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId')
export class PanelController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly bookings: PanelBookingsService,
    private readonly outcomes: BookingOutcomesService,
    private readonly bookingViews: PanelBookingViewsService,
    private readonly mover: BookingMoverService,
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
      webBookings: webBookingSettingsOf(c),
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
    return (await this.bookingViews.of(club, [b]))[0];
  }

  @Post('bookings/:bookingId/cancel')
  async cancelBooking(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @CurrentUser() user: User,
  ) {
    const club = await this.clubs.getById(clubId);
    return (await this.bookingViews.of(club, [await this.bookings.cancel(club, user.id, bookingId)]))[0];
  }

  /** Cambia el día, la hora, la duración o la cancha de un turno sin cancelarlo (misma reserva, mismo código). */
  @Post('bookings/:bookingId/move')
  async moveBooking(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @CurrentUser() user: User,
    @Body() dto: MoveBookingDto,
  ) {
    const club = await this.clubs.getById(clubId);
    const b = await this.mover.move(club, user.id, bookingId, {
      courtId: dto.courtId,
      startsAt: new Date(dto.startsAt),
      endsAt: new Date(dto.endsAt),
    });
    return (await this.bookingViews.of(club, [b]))[0];
  }

  /** El jugador no se presentó: strike para su número. */
  @Post('bookings/:bookingId/no-show')
  async noShow(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    const club = await this.clubs.getById(clubId);
    return (await this.bookingViews.of(club, [await this.outcomes.markNoShow(club, bookingId)]))[0];
  }

  /** Deshace un "no vino" marcado por error. */
  @Post('bookings/:bookingId/attended')
  async attended(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    const club = await this.clubs.getById(clubId);
    return (await this.bookingViews.of(club, [await this.outcomes.markAttended(club, bookingId)]))[0];
  }

  /** "Empezó": hora real de inicio (sin `startedAt` = ahora). También corrige la hora. Cuenta como "vino". */
  @Post('bookings/:bookingId/start')
  async start(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() dto: StartBookingDto,
  ) {
    const club = await this.clubs.getById(clubId);
    const startedAt = dto.startedAt ? new Date(dto.startedAt) : undefined;
    return (await this.bookingViews.of(club, [await this.outcomes.start(club, bookingId, startedAt)]))[0];
  }

  /** Deshace "Empezó" (se tocó por error). */
  @Delete('bookings/:bookingId/start')
  async unstart(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    const club = await this.clubs.getById(clubId);
    return (await this.bookingViews.of(club, [await this.outcomes.unstart(club, bookingId)]))[0];
  }

  /** "Terminó": se fueron y la cancha quedó libre (el panel deja de mostrar el contador en todos los dispositivos). */
  @Post('bookings/:bookingId/end')
  async end(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    const club = await this.clubs.getById(clubId);
    return (await this.bookingViews.of(club, [await this.outcomes.end(club, bookingId)]))[0];
  }

  /** Deshace "Terminó" (se tocó por error). */
  @Delete('bookings/:bookingId/end')
  async unend(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    const club = await this.clubs.getById(clubId);
    return (await this.bookingViews.of(club, [await this.outcomes.unend(club, bookingId)]))[0];
  }

  @Post('bookings/:bookingId/approve')
  async approve(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @CurrentUser() user: User,
  ) {
    const club = await this.clubs.getById(clubId);
    return (await this.bookingViews.of(club, [await this.outcomes.approve(club, user.id, bookingId)]))[0];
  }

  @Post('bookings/:bookingId/reject')
  async reject(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @CurrentUser() user: User,
  ) {
    const club = await this.clubs.getById(clubId);
    return (await this.bookingViews.of(club, [await this.outcomes.reject(club, user.id, bookingId)]))[0];
  }
}
