import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { Booking } from '@/bookings/booking.entity';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { defaultPlayers, turnPayment } from './core/turn-payment';
import { Payment, type TurnPaymentMethod } from './payment.entity';

/** De los días anteriores se muestran los más recientes; el total los cuenta a todos. */
export const MAX_EARLIER = 100;

export interface NewPayment {
  method: TurnPaymentMethod;
  players: number;
  /** Lo pagado hasta ahora según quien cobra. */
  expectedPaid: number;
  /** Sin monto: la parte de esos jugadores. Con monto: lo que dieron, aunque sea de más. */
  amount?: number;
}

/** ¿Se cobra este turno? No los bloqueos, cancelados, "no vino", sin aprobar, sin precio ni los de antes de que existiera el cobro. */
export const isChargeable = (b: Booking, club: Club) =>
  b.kind === 'booking' &&
  (b.status === 'confirmed' || b.status === 'completed') &&
  !!b.price &&
  b.startsAt >= club.paymentsSince;

/** Cobro de cada turno: anotar, anular y qué falta cobrar. */
@Injectable()
export class TurnPaymentsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly availability: AvailabilityService,
  ) {}

  async add(club: Club, userId: string, bookingId: string, input: NewPayment) {
    return this.locked(club, bookingId, async (em, b) => {
      if (!isChargeable(b, club)) {
        throw new ApiError(HttpStatus.CONFLICT, 'NOT_CHARGEABLE', 'Este turno no se cobra. Actualizá la agenda.');
      }
      const payments = await em.findBy(Payment, { bookingId });
      const court = await em.findOneByOrFail(Court, { id: b.courtId });
      const turn = turnPayment(b.price!, b.players ?? defaultPlayers(court.sportCode), payments);
      const amount = input.amount ?? turn.amounts[input.players - 1];
      // Otro encargado anotó mientras tanto, o es un reintento de uno que sí se guardó: no se cobra dos veces.
      if (turn.paidAmount !== input.expectedPaid || amount === undefined) {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'PAYMENT_CHANGED',
          'Cambió lo pagado de este turno. Fijate cuánto falta.',
        );
      }
      return em.save(
        em.create(Payment, {
          bookingId,
          amount,
          method: input.method,
          players: input.players,
          createdByUserId: userId,
        }),
      );
    });
  }

  /** Anula un pago mal anotado (no lo borra). Si ya estaba anulado, no cambia quién ni cuándo. */
  async void(club: Club, userId: string, bookingId: string, paymentId: string, now = new Date()) {
    return this.locked(club, bookingId, async (em) => {
      if (!(await em.existsBy(Payment, { id: paymentId, bookingId }))) throw notFound('No encontramos ese pago.');
      await em.update(
        Payment,
        { id: paymentId, bookingId, voidedAt: IsNull() },
        { voidedAt: now, voidedByUserId: userId },
      );
    });
  }

  /** Cuántos juegan en este turno. */
  async setPlayers(club: Club, bookingId: string, players: number) {
    return this.locked(club, bookingId, async (em, b) => {
      if (!isChargeable(b, club)) {
        throw new ApiError(HttpStatus.CONFLICT, 'NOT_CHARGEABLE', 'Este turno no se cobra. Actualizá la agenda.');
      }
      await em.update(Booking, { id: bookingId }, { players });
    });
  }

  booking(club: Club, bookingId: string) {
    return this.ds.getRepository(Booking).findOneOrFail({
      where: { id: bookingId, clubId: club.id },
      relations: { customer: true },
    });
  }

  /** Turnos terminados a los que les falta plata. Con `date`, solo los de esa jornada. "Hoy" es la jornada de hoy. */
  async pending(club: Club, date?: string, now = new Date()) {
    const today = this.availability.today(club, now);
    const courts = await this.ds.getRepository(Court).find({
      where: { clubId: club.id },
      relations: { priceRules: true },
    });
    const todayFrom = this.availability.journeyWindow(club, today, courts).from;
    const range = date ? this.availability.journeyWindow(club, date, courts) : null;
    const rows = await this.ds.query<{ id: string; startsAt: Date; due: number }[]>(
      `SELECT b.id, b.starts_at AS "startsAt", (b.price - COALESCE(p.paid, 0))::int AS due
       FROM bookings b
       LEFT JOIN LATERAL (
         SELECT SUM(amount) AS paid FROM payments WHERE booking_id = b.id AND voided_at IS NULL
       ) p ON true
       WHERE b.club_id = $1 AND b.kind = 'booking' AND b.status IN ('confirmed', 'completed')
         AND b.starts_at >= $2 AND ($3::timestamptz IS NULL OR b.starts_at < $3)
         AND (b.ends_at <= $4 OR b.ended_at IS NOT NULL)
         AND b.price > COALESCE(p.paid, 0)
       ORDER BY b.starts_at DESC, b.id`,
      [club.id, range && range.from > club.paymentsSince ? range.from : club.paymentsSince, range?.to ?? null, now],
    );
    const todayRows = rows.filter((r) => r.startsAt >= todayFrom);
    const earlierRows = rows.filter((r) => r.startsAt < todayFrom);
    const ids = [...todayRows, ...earlierRows.slice(0, MAX_EARLIER)].map((r) => r.id);
    const found = await this.ds
      .getRepository(Booking)
      .find({ where: { id: In(ids), clubId: club.id }, relations: { customer: true } });
    const byId = new Map(found.map((b) => [b.id, b]));
    const group = (list: typeof rows) => ({
      count: list.length,
      total: list.reduce((sum, r) => sum + r.due, 0),
      bookings: list.map((r) => byId.get(r.id)).filter((b): b is Booking => !!b),
    });
    return { today: group(todayRows), earlier: group(earlierRows) };
  }

  /** Con el turno bloqueado: dos encargados anotando a la vez van de a uno. */
  private locked<T>(club: Club, bookingId: string, fn: (em: EntityManager, b: Booking) => Promise<T>) {
    return this.ds.transaction(async (em) => {
      const b = await em.findOne(Booking, {
        where: { id: bookingId, clubId: club.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!b) throw notFound('No encontramos esa reserva.');
      return fn(em, b);
    });
  }
}
