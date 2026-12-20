import { CourtEditorService } from '@/courts/court-editor.service';
import { Module } from '@nestjs/common';
import { BillingModule } from '@/billing/billing.module';
import { AdminAuthController } from './admin-auth.controller';
import { AdminBillingController } from './admin-billing.controller';
import { AdminClubsController } from './admin-clubs.controller';
import { AdminClubsQueries } from './admin-clubs.queries';
import { AdminClubsService } from './admin-clubs.service';
import { AdminAccountOfferService } from './admin-account-offer.service';
import { AdminFunnelController } from './admin-funnel.controller';
import { AdminFunnelService } from './admin-funnel.service';
import { AdminStatsController } from './admin-stats.controller';
import { AdminWeeklyService } from './admin-weekly.service';
import { AdminTwoFactorService } from './admin-two-factor.service';

/** Rutas /admin/** para pelota-ya-admin. La sesión y los roles los resuelve AuthModule (global). */
@Module({
  imports: [BillingModule],
  controllers: [
    AdminAuthController,
    AdminBillingController,
    AdminClubsController,
    AdminFunnelController,
    AdminStatsController,
  ],
  providers: [
    AdminAccountOfferService,
    AdminClubsQueries,
    AdminClubsService,
    AdminFunnelService,
    AdminTwoFactorService,
    AdminWeeklyService,
    CourtEditorService,
  ],
})
export class AdminModule {}
