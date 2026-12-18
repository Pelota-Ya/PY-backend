import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { CurrentUser } from '@/auth/decorators';
import { PanelBookingViewsService } from '@/bookings/panel-booking-views.service';
import type { Club } from '@/clubs/club.entity';
import { ClubsService } from '@/clubs/clubs.service';
import { TurnPaymentsService } from '@/payments/turn-payments.service';
import type { User } from '@/users/user.entity';
import { BookingPlayersDto, CreatePaymentDto, PendingPaymentsQueryDto } from './panel-payments.dto';

/** Cobro de los turnos. Dueño y empleados: el que está en la cancha es el que cobra. */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId')
export class PanelPaymentsController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly payments: TurnPaymentsService,
    private readonly views: PanelBookingViewsService,
  ) {}

  @Get('payments/pending')
  async pending(@Param('clubId', ParseUUIDPipe) clubId: string, @Query() q: PendingPaymentsQueryDto) {
    const club = await this.clubs.getById(clubId);
    const { today, earlier } = await this.payments.pending(club, q.date);
    const items = await this.views.of(club, [...today.bookings, ...earlier.bookings]);
    const split = today.bookings.length;
    return {
      count: today.count + earlier.count,
      total: today.total + earlier.total,
      today: { count: today.count, total: today.total, items: items.slice(0, split) },
      earlier: { count: earlier.count, total: earlier.total, items: items.slice(split) },
    };
  }

  @Post('bookings/:id/payments')
  async add(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreatePaymentDto,
    @CurrentUser() user: User,
  ) {
    const club = await this.clubs.getById(clubId);
    const payment = await this.payments.add(club, user.id, id, dto);
    return { paymentId: payment.id, amount: payment.amount, booking: await this.view(club, id) };
  }

  @Delete('bookings/:id/payments/:paymentId')
  async void(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @CurrentUser() user: User,
  ) {
    const club = await this.clubs.getById(clubId);
    await this.payments.void(club, user.id, id, paymentId);
    return this.view(club, id);
  }

  @Patch('bookings/:id/players')
  async players(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BookingPlayersDto,
  ) {
    const club = await this.clubs.getById(clubId);
    await this.payments.setPlayers(club, id, dto.players);
    return this.view(club, id);
  }

  private async view(club: Club, id: string) {
    return (await this.views.of(club, [await this.payments.booking(club, id)]))[0];
  }
}
