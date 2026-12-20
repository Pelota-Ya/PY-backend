import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { AdminArea } from '@/auth/platform-role.guard';
import { ClubFunnelDto, FunnelListDto } from '@/funnel/funnel.dto';
import { AdminAccountOfferService } from './admin-account-offer.service';
import { AdminFunnelService } from './admin-funnel.service';

/** Embudo de reserva. Lo lee todo el equipo. */
@AdminArea()
@Controller('admin')
export class AdminFunnelController {
  constructor(
    private readonly funnel: AdminFunnelService,
    private readonly accountOffer: AdminAccountOfferService,
  ) {}

  @Get('stats/funnel')
  list(@Query() q: FunnelListDto) {
    return this.funnel.list(q.period);
  }

  /** La oferta de cuenta después de reservar, por semana. */
  @Get('stats/account-offer')
  accountOfferWeekly() {
    return this.accountOffer.weekly();
  }

  @Get('clubs/:id/funnel')
  detail(@Param('id', ParseUUIDPipe) id: string, @Query() q: ClubFunnelDto) {
    return this.funnel.detail(id, q.period, q.device);
  }
}
