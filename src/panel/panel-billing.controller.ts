import { Controller, Get, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { ClubRoles } from '@/auth/decorators';
import { BillingService } from '@/billing/billing.service';

/** "Mi plan": cuánto paga el club por Pelota Ya, hasta cuándo y cómo. Solo el dueño (es plata del club). */
@UseGuards(ClubAccessGuard)
@ClubRoles('owner')
@Controller('clubs/:clubId/billing')
export class PanelBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  get(@Param('clubId', ParseUUIDPipe) clubId: string) {
    return this.billing.forClub(clubId);
  }
}
