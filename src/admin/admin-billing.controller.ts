import { Body, Controller, Get, HttpCode, Ip, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '@/auth/decorators';
import { AdminArea, PlatformRoles } from '@/auth/platform-role.guard';
import { BillingService } from '@/billing/billing.service';
import type { User } from '@/users/user.entity';
import { PaymentDto, TrialDto, VoidPaymentDto } from './admin-billing.dto';

/** Cobro a los clubes: lo manejan superadmin y ventas. Soporte no ve plata. */
@AdminArea()
@PlatformRoles('superadmin', 'sales')
@Controller('admin')
export class AdminBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('billing')
  list() {
    return this.billing.overview();
  }

  @Get('clubs/:id/billing')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.billing.detail(id);
  }

  @Patch('clubs/:id/trial')
  async trial(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TrialDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.billing.setTrial(id, dto.trialEndsOn, dto.reason, { userId: user.id, ip });
    return this.billing.detail(id);
  }

  @Post('clubs/:id/payments')
  async pay(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PaymentDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.billing.registerPayment(id, dto, { userId: user.id, ip });
    return this.billing.detail(id);
  }

  @HttpCode(200)
  @Post('clubs/:id/payments/:paymentId/void')
  async voidPayment(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: VoidPaymentDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.billing.voidPayment(id, paymentId, dto.reason, { userId: user.id, ip });
    return this.billing.detail(id);
  }
}
