import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { Club } from '@/clubs/club.entity';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import { User } from '@/users/user.entity';
import type { Booking } from './booking.entity';
import { panelBookingView } from './booking.views';

/** Reservas como las ve el panel, con el nivel actual de cada cliente (faltazos, bloqueado) y quién las cambió o canceló. */
@Injectable()
export class PanelBookingViewsService {
  constructor(
    private readonly trust: CustomerTrustService,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  async of(club: Club, bookings: Booking[]) {
    const ids = bookings.map((b) => b.customerId).filter((id): id is string => !!id);
    const userIds = [
      ...new Set(bookings.flatMap((b) => [b.movedByUserId, b.cancelledByUserId]).filter((id): id is string => !!id)),
    ];
    const [trust, users] = await Promise.all([
      this.trust.trustOfMany(club.id, ids, new Date()),
      userIds.length ? this.users.find({ where: { id: In(userIds) }, select: { id: true, name: true } }) : [],
    ]);
    const names = new Map(users.map((u) => [u.id, u.name]));
    return bookings.map((b) => panelBookingView(b, trust, names));
  }
}
