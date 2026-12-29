import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClubStaffService } from './club-members/club-staff.service';
import { BillingModule } from './billing/billing.module';
import { PanelBillingController } from './panel/panel-billing.controller';
import { PanelPaymentsController } from './panel/panel-payments.controller';
import { TurnPaymentsService } from './payments/turn-payments.service';
import { PanelMembersController } from './panel/panel-members.controller';
import { PanelCustomersController } from './panel/panel-customers.controller';
import { CustomerDirectoryService } from './customers/customer-directory.service';
import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { AvailabilityService } from './availability/availability.service';
import { BookingLifecycleService } from './bookings/booking-lifecycle.service';
import { BookingOutcomesService } from './bookings/booking-outcomes.service';
import { BlockRangeService } from './bookings/block-range.service';
import { BurstAlertService } from './bookings/burst-alert.service';
import { PanelAgendaService } from './bookings/panel-agenda.service';
import { PanelBookingViewsService } from './bookings/panel-booking-views.service';
import { BookingMoverService } from './bookings/booking-mover.service';
import { PanelBookingsService } from './bookings/panel-bookings.service';
import { PublicBookingsService } from './bookings/public-bookings.service';
import { ClubImagesModule } from './club-images/club-images.module';
import { ClubVersionService } from './clubs/club-version.service';
import { ClubsService } from './clubs/clubs.service';
import { TurnstileService } from './common/turnstile.service';
import { ENTITIES } from './config/entities';
import { env } from './config/env';
import { typeormOptions } from './config/typeorm-options';
import { TOO_MANY_REQUESTS_MESSAGE } from './common/api-error';
import { CustomerTrustService } from './customers/customer-trust.service';
import { CustomersService } from './customers/customers.service';
import { VisitEventsService } from './funnel/visit-events.service';
import { HealthController } from './health.controller';
import { CourtDeletionService } from './courts/court-deletion.service';
import { CourtEditorService } from './courts/court-editor.service';
import { NotificationsService } from './notifications/notifications.service';
import { PanelController } from './panel/panel.controller';
import { PanelAgendaController } from './panel/panel-agenda.controller';
import { PanelBlocksController } from './panel/panel-blocks.controller';
import { PanelStatsController } from './panel/panel-stats.controller';
import { PanelVersionController } from './panel/panel-version.controller';
import { ClubStatsService } from './stats/club-stats.service';
import { PanelClubImagesController } from './panel/panel-club-images.controller';
import { PanelCourtsController } from './panel/panel-courts.controller';
import { PanelNotificationsController } from './panel/panel-notifications.controller';
import { PanelRecurringController } from './panel/panel-recurring.controller';
import { PanelRecurringRequestsController } from './panel/panel-recurring-requests.controller';
import { WebSafetyController } from './panel/web-safety.controller';
import { ClubDirectoryService } from './public/club-directory.service';
import { GoogleTokenService } from './public/player/google-token.service';
import { PlayerAuthService } from './public/player/player-auth.service';
import { PlayerController } from './public/player/player.controller';
import { PublicController } from './public/public.controller';
import { RecurringBookingsService } from './recurring-bookings/recurring-bookings.service';
import { RecurringPreviewService } from './recurring-bookings/recurring-preview.service';
import { RecurringOccurrenceMoverService } from './recurring-bookings/recurring-occurrence-mover.service';
import { RecurringDatesService } from './recurring-bookings/recurring-dates.service';
import { RecurringEditorService } from './recurring-bookings/recurring-editor.service';
import { RecurringMaterializerService } from './recurring-bookings/recurring-materializer.service';
import { RecurringRequestsService } from './recurring-bookings/recurring-requests.service';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({ useFactory: () => typeormOptions(env().DATABASE_URL) }),
    TypeOrmModule.forFeature(ENTITIES),
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 120 }],
      // Lo ve el jugador tal cual: en español y sin el nombre de la excepción.
      errorMessage: TOO_MANY_REQUESTS_MESSAGE,
    }),
    ScheduleModule.forRoot(),
    AuthModule,
    AdminModule,
    BillingModule,
    ClubImagesModule,
  ],
  controllers: [
    HealthController,
    PublicController,
    PlayerController,
    PanelController,
    PanelAgendaController,
    PanelBlocksController,
    PanelStatsController,
    PanelCourtsController,
    PanelClubImagesController,
    PanelRecurringController,
    PanelRecurringRequestsController,
    WebSafetyController,
    PanelMembersController,
    PanelCustomersController,
    PanelNotificationsController,
    PanelBillingController,
    PanelPaymentsController,
    PanelVersionController,
  ],
  providers: [
    // Orden de guards globales: throttle → JwtAuthGuard (registrado en AuthModule).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    ClubsService,
    ClubVersionService,
    CourtEditorService,
    CourtDeletionService,
    AvailabilityService,
    CustomersService,
    CustomerTrustService,
    TurnstileService,
    ClubDirectoryService,
    PlayerAuthService,
    GoogleTokenService,
    PublicBookingsService,
    PanelBookingsService,
    BookingMoverService,
    BlockRangeService,
    PanelAgendaService,
    ClubStatsService,
    PanelBookingViewsService,
    RecurringMaterializerService,
    RecurringBookingsService,
    RecurringEditorService,
    RecurringDatesService,
    RecurringOccurrenceMoverService,
    RecurringPreviewService,
    RecurringRequestsService,
    BookingLifecycleService,
    BookingOutcomesService,
    BurstAlertService,
    ClubStaffService,
    CustomerDirectoryService,
    NotificationsService,
    VisitEventsService,
    TurnPaymentsService,
  ],
})
export class AppModule {}
