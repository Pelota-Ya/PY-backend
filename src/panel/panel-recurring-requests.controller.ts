import { Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { CurrentUser } from '@/auth/decorators';
import type { Booking } from '@/bookings/booking.entity';
import { panelBookingView } from '@/bookings/booking.views';
import type { Club } from '@/clubs/club.entity';
import { ClubsService } from '@/clubs/clubs.service';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import { RecurringRequestsService } from '@/recurring-bookings/recurring-requests.service';
import { User } from '@/users/user.entity';

/**
 * Pedidos de turno fijo hechos desde la web del jugador. Los resuelve cualquier encargado (dueño o staff), como el
 * resto de los turnos fijos.
 */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId')
export class PanelRecurringRequestsController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly requests: RecurringRequestsService,
    private readonly trust: CustomerTrustService,
  ) {}

  private async views(club: Club, bookings: Booking[]) {
    const ids = bookings.map((b) => b.customerId).filter((id): id is string => !!id);
    const trust = await this.trust.trustOfMany(club.id, ids, new Date());
    return bookings.map((b) => panelBookingView(b, trust));
  }

  @Get('recurring-requests')
  async pending(@Param('clubId', ParseUUIDPipe) clubId: string) {
    const club = await this.clubs.getById(clubId);
    return this.views(club, await this.requests.pending(club));
  }

  @Post('bookings/:bookingId/recurring-request/approve')
  async approve(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @CurrentUser() user: User,
  ) {
    const club = await this.clubs.getById(clubId);
    const { booking, recurringBooking } = await this.requests.approve(club, user.id, bookingId);
    return { booking: (await this.views(club, [booking]))[0], recurringBooking };
  }

  @Post('bookings/:bookingId/recurring-request/reject')
  async reject(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    const club = await this.clubs.getById(clubId);
    return (await this.views(club, [await this.requests.reject(club, bookingId)]))[0];
  }
}
