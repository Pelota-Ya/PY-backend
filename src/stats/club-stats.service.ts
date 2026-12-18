import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, MoreThan, Repository } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { Booking } from '@/bookings/booking.entity';
import type { Club } from '@/clubs/club.entity';
import { type DateRange, rangeDays, resolvePeriod, type StatsPeriod } from './core/periods';
import { computeStats, type PeriodStats, SOLD } from './core/stats';

/**
 * Resumen del club para el panel: el período pedido y el anterior, para comparar.
 * shortcut: los turnos ofrecidos salen de las franjas y canchas activas de HOY (no hay historial de franjas); si el club
 * cambió horarios en el medio, la ocupación de meses viejos es aproximada. Guardar historial si los clubes lo piden.
 */
@Injectable()
export class ClubStatsService {
  constructor(
    private readonly availability: AvailabilityService,
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
  ) {}

  async stats(club: Club, period: StatsPeriod, sport?: string, now = new Date()) {
    const { current, previous } = resolvePeriod(period, this.availability.today(club, now));
    const [cur, prev] = await Promise.all([
      this.forRange(club, current, sport, now),
      this.forRange(club, previous, sport, now),
    ]);
    return { period, timezone: club.timezone, current: cur, previous: prev };
  }

  private async forRange(club: Club, range: DateRange, sport: string | undefined, now: Date): Promise<PeriodStats> {
    const days = await this.availability.range(club, range.from, rangeDays(range), { sport, now, ignoreLead: true });
    const courts = days[0].courts.map((c) => c.court);
    const journeys = days.map((d) => ({ date: d.date, ...this.availability.journeyWindow(club, d.date, courts) }));
    // Solo canchas activas (las mismas de los turnos ofrecidos): así la suma por cancha da el total.
    // Por solapamiento y no por inicio: un bloqueo de jueves a domingo tapa los turnos del sábado aunque empiece antes.
    const bookings = courts.length
      ? await this.bookings.find({
          where: {
            clubId: club.id,
            courtId: In(courts.map((c) => c.id)),
            status: In(SOLD),
            startsAt: LessThan(journeys[journeys.length - 1].to),
            endsAt: MoreThan(journeys[0].from),
          },
          relations: { customer: true },
        })
      : [];
    return computeStats({
      range,
      timezone: club.timezone,
      journeys,
      courts: courts.map(({ id, name, sportCode }) => ({ id, name, sportCode })),
      slots: days.flatMap((d) =>
        d.courts.flatMap(({ court, slots }) =>
          slots.map((s) => ({ courtId: court.id, date: d.date, startsAt: s.startsAt, endsAt: s.endsAt })),
        ),
      ),
      bookings: bookings.map((b) => ({
        courtId: b.courtId,
        startsAt: b.startsAt,
        endsAt: b.endsAt,
        price: b.price,
        status: b.status,
        kind: b.kind,
        source: b.source,
        recurringBookingId: b.recurringBookingId,
        customerId: b.customerId,
        customerName: b.customer?.name ?? null,
      })),
    });
  }
}
