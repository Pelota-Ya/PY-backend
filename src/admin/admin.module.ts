import { CourtEditorService } from '@/courts/court-editor.service';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { Booking } from '@/bookings/booking.entity';
import { Court } from '@/courts/court.entity';
import { ClubStatsService } from '@/stats/club-stats.service';
import { BillingModule } from '@/billing/billing.module';
import { ClubImagesModule } from '@/club-images/club-images.module';
import { AdminAuthController } from './admin-auth.controller';
import { AdminBillingController } from './admin-billing.controller';
import { AdminCancellationsService } from './admin-cancellations.service';
import { AdminClubsController } from './admin-clubs.controller';
import { AdminClubsQueries } from './admin-clubs.queries';
import { AdminClubsService } from './admin-clubs.service';
import { AdminApprovalsService } from './admin-approvals.service';
import { AdminDemandService } from './admin-demand.service';
import { AdminAccountOfferService } from './admin-account-offer.service';
import { AdminFunnelController } from './admin-funnel.controller';
import { AdminFunnelService } from './admin-funnel.service';
import { AdminOccupancyService } from './admin-occupancy.service';
import { AdminPlayersController } from './admin-players.controller';
import { AdminPlayersService } from './admin-players.service';
import { AdminRevenueService } from './admin-revenue.service';
import { AdminStatsController } from './admin-stats.controller';
import { AdminWeeklyService } from './admin-weekly.service';
import { AdminTwoFactorService } from './admin-two-factor.service';

/** Rutas /admin/** para pelota-ya-admin. La sesión y los roles los resuelve AuthModule (global). */
@Module({
  // Booking y Court: la ocupación usa el mismo cálculo que el resumen del panel (ClubStatsService).
  imports: [BillingModule, ClubImagesModule, TypeOrmModule.forFeature([Booking, Court])],
  controllers: [
    AdminAuthController,
    AdminBillingController,
    AdminClubsController,
    AdminFunnelController,
    AdminPlayersController,
    AdminStatsController,
  ],
  providers: [
    AdminAccountOfferService,
    AdminApprovalsService,
    AdminCancellationsService,
    AdminClubsQueries,
    AdminClubsService,
    AdminDemandService,
    AdminFunnelService,
    AdminOccupancyService,
    AdminPlayersService,
    AdminRevenueService,
    AdminTwoFactorService,
    AdminWeeklyService,
    AvailabilityService,
    ClubStatsService,
    CourtEditorService,
  ],
})
export class AdminModule {}
