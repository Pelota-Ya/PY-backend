import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, MoreThan, Repository } from 'typeorm';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import type { Club } from '@/clubs/club.entity';
import { ApiError } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import {
  addLocalDays,
  carryOverMinutes,
  instantToLocalDate,
  isValidLocalDate,
  localDayOfWeek,
  localToInstant,
} from './core/local-time';
import { rangePrice } from './core/range-price';
import { buildSlots, type Slot } from './core/slots';

export interface CourtDay {
  court: Court;
  slots: Slot[];
}

export interface SlotOptions {
  sport?: string;
  now?: Date;
  /** El panel ve todos los horarios, aunque falte menos que la anticipación mínima de la web. */
  ignoreLead?: boolean;
}

/** Tope de días por pedido: el más largo es el mes de la agenda. */
export const MAX_RANGE_DAYS = 31;

const badDate = () => new ApiError(HttpStatus.BAD_REQUEST, 'BAD_DATE', 'La fecha no es válida.');

/**
 * Dos formas de mirar un día:
 * - Jornada (`day`): las franjas que ABREN ese día, aunque terminen después de medianoche. Es la vista del club.
 * - Día calendario (`calendarDay`): los turnos que EMPIEZAN ese día. Es la vista del jugador
 *   (un 00:30 del sábado aparece el sábado aunque sea de la franja del viernes).
 */
@Injectable()
export class AvailabilityService {
  constructor(
    @InjectRepository(Court) private readonly courts: Repository<Court>,
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
  ) {}

  /** Hoy en la zona del club (YYYY-MM-DD). */
  today(club: Club, now = new Date()): string {
    return instantToLocalDate(now, club.timezone);
  }

  /** La fecha calendario tiene que estar entre hoy y hoy + ventana de reserva del club. */
  assertBookableDate(club: Club, date: string, now = new Date()): void {
    if (!isValidLocalDate(date)) throw badDate();
    const today = this.today(club, now);
    if (date < today || date > addLocalDays(today, club.bookingWindowDays)) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'OUT_OF_WINDOW',
        // plural-ok: no se edita, vale 14
        `Se puede reservar desde hoy hasta ${club.bookingWindowDays} días adelante.`,
      );
    }
  }

  private loadCourts(club: Club, sport?: string) {
    return this.courts.find({
      where: { clubId: club.id, active: true, ...(sport ? { sportCode: sport } : {}) },
      relations: { priceRules: true },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
  }

  /**
   * Ventana de la jornada de `date`: arranca después de lo que dejó la franja nocturna del día anterior
   * y termina cuando cierra la última franja del día (aunque sea 01:00 del día siguiente).
   */
  journeyWindow(club: Club, date: string, courts: Court[]): { from: Date; to: Date } {
    const rules = courts.flatMap((c) => c.priceRules);
    const prev = carryOverMinutes(rules, localDayOfWeek(addLocalDays(date, -1), club.timezone));
    const own = carryOverMinutes(rules, localDayOfWeek(date, club.timezone));
    return { from: localToInstant(date, prev, club.timezone), to: localToInstant(date, 1440 + own, club.timezone) };
  }

  /** Jornada: horarios de las franjas que abren `date`, por cancha. */
  async day(club: Club, date: string, opts: SlotOptions = {}): Promise<CourtDay[]> {
    const [only] = await this.range(club, date, 1, opts);
    return only.courts;
  }

  /**
   * Jornadas de `days` días seguidos desde `from` (semana y mes de la agenda). Lee las canchas y las reservas una sola
   * vez para toda la ventana: cada día da lo mismo que `day()`.
   */
  async range(
    club: Club,
    from: string,
    days: number,
    opts: SlotOptions = {},
  ): Promise<{ date: string; courts: CourtDay[] }[]> {
    if (!isValidLocalDate(from)) throw badDate();
    if (!Number.isInteger(days) || days < 1 || days > MAX_RANGE_DAYS) {
      throw new ApiError(HttpStatus.BAD_REQUEST, 'BAD_RANGE', `Se pueden pedir de 1 a ${MAX_RANGE_DAYS} días.`);
    }
    const dates = Array.from({ length: days }, (_, i) => addLocalDays(from, i));
    const courts = await this.loadCourts(club, opts.sport);
    const byDate = await this.slotsFor(club, courts, dates, opts.now ?? new Date(), opts.ignoreLead);
    return dates.map((date, i) => ({ date, courts: byDate[i] }));
  }

  /** Día calendario: turnos que empiezan en `date` (incluye la madrugada de la franja del día anterior). */
  async calendarDay(club: Club, date: string, opts: { sport?: string; now?: Date } = {}): Promise<CourtDay[]> {
    if (!isValidLocalDate(date)) throw badDate();
    const courts = await this.loadCourts(club, opts.sport);
    const [prev, own] = await this.slotsFor(club, courts, [addLocalDays(date, -1), date], opts.now ?? new Date());
    return own.map(({ court, slots }, i) => ({
      court,
      slots: [...prev[i].slots, ...slots]
        .filter((s) => instantToLocalDate(s.startsAt, club.timezone) === date)
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()),
    }));
  }

  /**
   * Slots de cada jornada de `dates` (días seguidos, en orden), por cancha. Una jornada puede seguir hasta el día
   * siguiente (franjas que cruzan la medianoche), por eso la ventana de reservas llega dos días después del último.
   */
  private async slotsFor(
    club: Club,
    courts: Court[],
    dates: string[],
    now: Date,
    ignoreLead = false,
  ): Promise<CourtDay[][]> {
    if (courts.length === 0) return dates.map(() => []);
    const from = localToInstant(dates[0], 0, club.timezone);
    const to = localToInstant(dates[dates.length - 1], 2 * 1440, club.timezone);
    const busy = await this.bookings.find({
      where: {
        courtId: In(courts.map((c) => c.id)),
        status: In(ACTIVE_STATUSES),
        startsAt: LessThan(to),
        endsAt: MoreThan(from),
      },
      select: { id: true, courtId: true, startsAt: true, endsAt: true },
    });
    return dates.map((date) =>
      courts.map((court) => ({
        court,
        slots: buildSlots({
          rules: court.priceRules,
          date,
          timezone: club.timezone,
          slotMinutes: court.slotMinutes,
          busy: busy.filter((b) => b.courtId === court.id),
          now,
          minLeadMinutes: ignoreLead ? -1e9 : club.minLeadMinutes,
        }),
      })),
    );
  }

  /** Slot ofrecido que empieza exactamente en `startsAt` (busca en la jornada del día y del anterior). */
  async findOffered(club: Club, courtId: string, startsAt: Date, now: Date): Promise<Slot | null> {
    const date = instantToLocalDate(startsAt, club.timezone);
    for (const d of [date, addLocalDays(date, -1)]) {
      const days = await this.day(club, d, { now });
      const slot = days
        .find((x) => x.court.id === courtId)
        ?.slots.find((s) => s.startsAt.getTime() === startsAt.getTime());
      if (slot) return slot;
    }
    return null;
  }

  /** Valida el turno que quiere el jugador. La ventana se mide con el día calendario real del turno. */
  async resolveSlot(club: Club, court: Court, startsAt: Date, now = new Date()): Promise<Slot> {
    const slot = await this.findOffered(club, court.id, startsAt, now);
    if (!slot) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'SLOT_NOT_OFFERED',
        'Ese horario no está disponible para reservar.',
      );
    }
    this.assertBookableDate(club, instantToLocalDate(slot.startsAt, club.timezone), now);
    if (slot.startsAt.getTime() < now.getTime() + club.minLeadMinutes * 60_000) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'TOO_SOON',
        // plural-ok: no se edita, vale 30
        `Online se reserva con al menos ${club.minLeadMinutes} minutos de anticipación. Llamá al club.`,
      );
    }
    if (!slot.available)
      throw new ApiError(HttpStatus.CONFLICT, 'SLOT_TAKEN', 'Ese horario se acaba de ocupar. Elegí otro.');
    return slot;
  }

  /** Precio de la franja que contiene el minuto de inicio de un turno (null si cae fuera de franja). */
  async priceAt(club: Club, courtId: string, startsAt: Date): Promise<number | null> {
    const court = await this.courtWithRules(club, courtId);
    return court ? ruleAt(court, startsAt, club.timezone) : null;
  }

  /**
   * Precio de un turno de cualquier largo, sumando cada tramo a su franja (`rangePrice`): el de 120 min en una cancha
   * de 60 cuesta dos turnos. null si alguna parte cae fuera de horario (la cancha está cerrada).
   */
  async priceFor(club: Club, courtId: string, startsAt: Date, endsAt: Date): Promise<number | null> {
    const court = await this.courtWithRules(club, courtId);
    if (!court) return null;
    return rangePrice(startsAt, endsAt, court.slotMinutes, (t) => ruleAt(court, t, club.timezone));
  }

  private courtWithRules(club: Club, courtId: string) {
    return this.courts.findOne({ where: { id: courtId, clubId: club.id }, relations: { priceRules: true } });
  }
}

/** Precio de la franja que está abierta en ese instante (también la de la noche anterior que cruza la medianoche). */
function ruleAt(court: Court, startsAt: Date, timezone: string): number | null {
  const date = instantToLocalDate(startsAt, timezone);
  for (const d of [date, addLocalDays(date, -1)]) {
    const minute = Math.round((startsAt.getTime() - localToInstant(d, 0, timezone).getTime()) / 60_000);
    const dow = localDayOfWeek(d, timezone);
    const rule = court.priceRules.find((r) => {
      const end = r.endMinute <= r.startMinute ? r.endMinute + 1440 : r.endMinute;
      return r.dayOfWeek === dow && minute >= r.startMinute && minute < end;
    });
    if (rule) return rule.price;
  }
  return null;
}
