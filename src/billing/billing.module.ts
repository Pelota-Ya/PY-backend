import { Module } from '@nestjs/common';
import { BillingService } from './billing.service';

/** Cobro a los clubes. Las rutas viven en admin (registrar pagos) y en el panel (Mi plan). */
@Module({
  providers: [BillingService],
  exports: [BillingService],
})
export class BillingModule {}
