import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { ClubRoles, CurrentMember, CurrentUser } from '@/auth/decorators';
import { BurstAlertService } from '@/bookings/burst-alert.service';
import { PanelBookingViewsService } from '@/bookings/panel-booking-views.service';
import type { ClubMember } from '@/clubs/club-member.entity';
import { ClubsService } from '@/clubs/clubs.service';
import { ApiError } from '@/common/api-error';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import type { User } from '@/users/user.entity';
import { CancelBatchDto, TrustActionDto, WebBookingSettingsDto } from './panel.dto';

/**
 * Freno al acaparamiento de turnos, del lado del club: alerta de ráfaga, cancelación en lote,
 * confianza/bloqueo de un número y ajustes de las reservas web. Siempre filtrado por el clubId de la ruta.
 */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId')
export class WebSafetyController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly burst: BurstAlertService,
    private readonly trust: CustomerTrustService,
    private readonly bookingViews: PanelBookingViewsService,
  ) {}

  @Get('alerts')
  async alerts(@Param('clubId', ParseUUIDPipe) clubId: string) {
    const club = await this.clubs.getById(clubId);
    const { burst } = await this.burst.alerts(club);
    return {
      burst: burst
        ? {
            count: burst.count,
            since: burst.since.toISOString(),
            bookings: await this.bookingViews.of(club, burst.bookings),
          }
        : null,
    };
  }

  /** "Está todo bien": oculta la alerta actual. */
  @Post('alerts/burst/ack')
  @HttpCode(204)
  async ackBurst(@Param('clubId', ParseUUIDPipe) clubId: string) {
    await this.burst.acknowledge(await this.clubs.getById(clubId));
  }

  @Post('bookings/cancel-batch')
  @HttpCode(200)
  async cancelBatch(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @CurrentUser() user: User,
    @Body() dto: CancelBatchDto,
  ) {
    return this.burst.cancelBatch(await this.clubs.getById(clubId), user.id, dto.bookingIds);
  }

  /**
   * Bloquear lo puede hacer cualquier encargado (restringe). Marcar de confianza o desbloquear da privilegios:
   * solo el dueño, para que nadie del staff le saque el tope a un amigo.
   */
  @Patch('customers/:customerId/trust')
  async customerTrust(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: TrustActionDto,
    @CurrentUser() user: User,
    @CurrentMember() member: ClubMember,
  ) {
    if (dto.action !== 'block' && member.role !== 'owner') {
      throw new ApiError(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'Esta acción es solo para el dueño del club.');
    }
    return this.trust.applyAction(clubId, customerId, dto.action, user.id);
  }

  @ClubRoles('owner')
  @Patch('settings/web-bookings')
  async updateSettings(@Param('clubId', ParseUUIDPipe) clubId: string, @Body() dto: WebBookingSettingsDto) {
    return this.clubs.updateWebBookingSettings(clubId, dto);
  }
}
