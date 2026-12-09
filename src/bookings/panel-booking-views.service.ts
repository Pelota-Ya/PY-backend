import { Injectable } from '@nestjs/common';
import type { Club } from '@/clubs/club.entity';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import type { Booking } from './booking.entity';
import { panelBookingView } from './booking.views';

/** Reservas como las ve el panel, con el nivel actual de cada cliente (faltazos, bloqueado). */
@Injectable()
export class PanelBookingViewsService {
  constructor(private readonly trust: CustomerTrustService) {}

  async of(club: Club, bookings: Booking[]) {
    const ids = bookings.map((b) => b.customerId).filter((id): id is string => !!id);
    const trust = await this.trust.trustOfMany(club.id, ids, new Date());
    return bookings.map((b) => panelBookingView(b, trust));
  }
}
