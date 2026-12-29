import { Body, Controller, Get, HttpCode, Ip, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { CurrentUser } from '@/auth/decorators';
import { AdminArea, PlatformRoles } from '@/auth/platform-role.guard';
import { BillingService } from '@/billing/billing.service';
import { clubFee } from '@/billing/core/fee';
import type { User } from '@/users/user.entity';
import { AdjustChargeDto, PaymentDto, QuoteDto, ResetChargeDto, TrialDto, VoidPaymentDto } from './admin-billing.dto';
import { AdminRevenueService } from './admin-revenue.service';

/** Cobro a los clubes: lo manejan superadmin y ventas. Soporte no ve plata. */
@AdminArea()
@PlatformRoles('superadmin', 'sales')
@Controller('admin')
export class AdminBillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly revenue: AdminRevenueService,
  ) {}

  @Get('billing')
  list() {
    return this.billing.overview();
  }

  /** Plata que pasa por Pelota Ya: lo que cobró cada club por sus turnos jugados, mes a mes, contra el plan. */
  @Get('billing/revenue')
  revenueByClub() {
    return this.revenue.list();
  }

  /** Calculadora: cuánto pagaría un club que todavía no está cargado. No guarda nada. */
  @HttpCode(200)
  @Post('billing/quote')
  quote(@Body() { groups }: QuoteDto) {
    const courts = groups.flatMap(({ count, topPrice }) =>
      Array.from({ length: count }, () => ({ name: '', sportCode: '', topPrice })),
    );
    const { monthly, semester, annual, activeCourts } = clubFee(courts);
    return { monthly, semester, annual, activeCourts };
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

  /** Lo que se le cobra por un mes, cambiado a mano (un precio mal cargado, un acuerdo). */
  @Put('clubs/:id/charge')
  async adjustCharge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdjustChargeDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.billing.adjustCharge(id, dto, { userId: user.id, ip });
    return this.billing.detail(id);
  }

  @HttpCode(200)
  @Post('clubs/:id/charge/reset')
  async resetCharge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResetChargeDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.billing.resetCharge(id, dto, { userId: user.id, ip });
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
