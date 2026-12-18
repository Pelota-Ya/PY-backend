import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { Club } from '@/clubs/club.entity';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import { Court } from '@/courts/court.entity';
import { defaultPlayers, turnPayment } from '@/payments/core/turn-payment';
import { Payment } from '@/payments/payment.entity';
import { isChargeable } from '@/payments/turn-payments.service';
import { User } from '@/users/user.entity';
import type { Booking } from './booking.entity';
import { panelBookingView } from './booking.views';

/** Reservas como las ve el panel, con el nivel actual de cada cliente (faltazos, bloqueado) y quién las cambió o canceló. */
@Injectable()
export class PanelBookingViewsService {
  constructor(
    private readonly trust: CustomerTrustService,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Payment) private readonly payments: Repository<Payment>,
    @InjectRepository(Court) private readonly courts: Repository<Court>,
  ) {}

  async of(club: Club, bookings: Booking[]) {
    const ids = bookings.map((b) => b.customerId).filter((id): id is string => !!id);
    const [payments, courts] = bookings.length
      ? await Promise.all([
          this.payments.find({ where: { bookingId: In(bookings.map((b) => b.id)) }, order: { createdAt: 'ASC' } }),
          this.courts.find({ where: { clubId: club.id }, select: { id: true, sportCode: true } }),
        ])
      : [[], []];
    const userIds = [
      ...new Set(
        [
          ...bookings.flatMap((b) => [b.movedByUserId, b.cancelledByUserId]),
          ...payments.flatMap((p) => [p.createdByUserId, p.voidedByUserId]),
        ].filter((id): id is string => !!id),
      ),
    ];
    const [trust, users] = await Promise.all([
      this.trust.trustOfMany(club.id, ids, new Date()),
      userIds.length ? this.users.find({ where: { id: In(userIds) }, select: { id: true, name: true } }) : [],
    ]);
    const names = new Map(users.map((u) => [u.id, u.name]));
    const sports = new Map(courts.map((c) => [c.id, c.sportCode]));
    return bookings.map((b) => {
      const own = payments.filter((p) => p.bookingId === b.id);
      return {
        ...panelBookingView(b, trust, names),
        ...paymentView(b, club, sports.get(b.courtId) ?? 'otro', own, names),
      };
    });
  }
}

/** Cómo viene el cobro de un turno. `paymentStatus` es null si no se cobra (bloqueo, cancelado, "no vino"…). */
function paymentView(b: Booking, club: Club, sportCode: string, payments: Payment[], names: Map<string, string>) {
  const usualPlayers = defaultPlayers(sportCode);
  const players = b.players ?? usualPlayers;
  const { status, ...t } = turnPayment(b.price ?? 0, players, payments);
  const chargeable = isChargeable(b, club);
  return {
    paymentStatus: chargeable ? status : null,
    players,
    /** Lo normal en ese deporte. */
    usualPlayers,
    paidAmount: t.paidAmount,
    paidPlayers: t.paidPlayers,
    dueAmount: chargeable ? t.dueAmount : 0,
    playersLeft: chargeable ? t.playersLeft : 0,
    /** Cuánto pagan 1, 2… `playersLeft` jugadores (el último completa lo que falta): el panel no hace la cuenta. */
    playerAmounts: chargeable ? t.amounts : [],
    /** Del más viejo al más nuevo, con los anulados (no suman). */
    payments: payments.map((p) => ({
      id: p.id,
      amount: p.amount,
      method: p.method,
      players: p.players,
      at: p.createdAt.toISOString(),
      byName: (p.createdByUserId && names.get(p.createdByUserId)) || null,
      voided: p.voidedAt
        ? { at: p.voidedAt.toISOString(), byName: (p.voidedByUserId && names.get(p.voidedByUserId)) || null }
        : null,
    })),
  };
}
