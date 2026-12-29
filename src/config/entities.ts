import { AdminAudit } from '@/admin/admin-audit.entity';
import { LoginFailure } from '@/auth/login-failure.entity';
import { RevokedSession } from '@/auth/revoked-session.entity';
import { ClubFeeAdjustment } from '@/billing/club-fee-adjustment.entity';
import { ClubFeeHistory } from '@/billing/club-fee-history.entity';
import { ClubPayment } from '@/billing/club-payment.entity';
import { Booking } from '@/bookings/booking.entity';
import { ClubImage } from '@/club-images/club-image.entity';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { Sport } from '@/courts/sport.entity';
import { Customer } from '@/customers/customer.entity';
import { CustomerOutcome } from '@/customers/customer-outcome.entity';
import { VisitEvent } from '@/funnel/visit-event.entity';
import { NotificationDismissal } from '@/notifications/notification-dismissal.entity';
import { Payment } from '@/payments/payment.entity';
import { Player } from '@/public/player/player.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { RecurringConflict } from '@/recurring-bookings/recurring-conflict.entity';
import { User } from '@/users/user.entity';

/**
 * Todas las entidades, como clases y no como patrón de archivos ("**\/*.entity.ts"). Con un patrón, en Windows
 * y con la carpeta abierta como "e:\…", Node carga dos veces cada archivo (una por import y otra por el patrón)
 * y TypeORM no encuentra las relaciones. Una entidad nueva se agrega acá: lo verifica entities.spec.ts.
 */
export const ENTITIES = [
  User,
  Club,
  ClubMember,
  Sport,
  Court,
  PriceRule,
  Customer,
  CustomerOutcome,
  Booking,
  RecurringBooking,
  RecurringConflict,
  AdminAudit,
  NotificationDismissal,
  RevokedSession,
  LoginFailure,
  VisitEvent,
  ClubPayment,
  ClubFeeHistory,
  ClubFeeAdjustment,
  Payment,
  Player,
  ClubImage,
];
