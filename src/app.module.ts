import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module';
import { AvailabilityService } from './availability/availability.service';
import { Booking } from './bookings/booking.entity';
import { PanelBookingsService } from './bookings/panel-bookings.service';
import { PublicBookingsService } from './bookings/public-bookings.service';
import { Club } from './clubs/club.entity';
import { ClubMember } from './clubs/club-member.entity';
import { ClubsService } from './clubs/clubs.service';
import { env } from './config/env';
import { typeormOptions } from './config/typeorm-options';
import { Court } from './courts/court.entity';
import { PriceRule } from './courts/price-rule.entity';
import { Sport } from './courts/sport.entity';
import { Customer } from './customers/customer.entity';
import { CustomersService } from './customers/customers.service';
import { HealthController } from './health.controller';
import { PanelController } from './panel/panel.controller';
import { PublicController } from './public/public.controller';
import { RecurringBooking } from './recurring-bookings/recurring-booking.entity';
import { RecurringConflict } from './recurring-bookings/recurring-conflict.entity';
import { RecurringMaterializerService } from './recurring-bookings/recurring-materializer.service';
import { User } from './users/user.entity';

const entities = [
  User,
  Club,
  ClubMember,
  Sport,
  Court,
  PriceRule,
  Customer,
  Booking,
  RecurringBooking,
  RecurringConflict,
];

@Module({
  imports: [
    TypeOrmModule.forRootAsync({ useFactory: () => typeormOptions(env().DATABASE_URL) }),
    TypeOrmModule.forFeature(entities),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    ScheduleModule.forRoot(),
    AuthModule,
  ],
  controllers: [HealthController, PublicController, PanelController],
  providers: [
    // Orden de guards globales: throttle → JwtAuthGuard (registrado en AuthModule).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    ClubsService,
    AvailabilityService,
    CustomersService,
    PublicBookingsService,
    PanelBookingsService,
    RecurringMaterializerService,
  ],
})
export class AppModule {}
