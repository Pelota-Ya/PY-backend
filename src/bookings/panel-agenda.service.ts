import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, In, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { AvailabilityService, type CourtDay } from '@/availability/availability.service';
import { addLocalDays, isValidLocalDate, localDayOfWeek } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import { ApiError } from '@/common/api-error';
import { RecurringConflict } from '@/recurring-bookings/recurring-conflict.entity';
import { Booking, type BookingStatus } from './booking.entity';

export interface AgendaDay {
  date: string;
  courts: CourtDay[];
  bookings: Booking[];
  conflicts: RecurringConflict[];
}

export interface MonthDay {
  date: string;
  /** Turnos del día, mismo criterio que el resumen del día en el panel (sin bloqueos ni canceladas). */
  bookings: number;
  /** Horarios libres que todavía no empezaron. */
  free: number;
  /** Alguna cancha tiene franjas ese día. */
  open: boolean;
}

/** Lo que cuenta como turno en los resúmenes: lo que se juega o se jugó (una pendiente también ocupa la cancha). */
const COUNTED: BookingStatus[] = ['confirmed', 'pending_approval', 'completed'];

/** Cuánto se puede mirar para atrás o para adelante en la agenda por semana. */
const MAX_DAYS_AWAY = 366;
/** Lo mismo por mes: se cuenta en meses enteros, así da igual qué día del mes es hoy. */
const MAX_MONTHS_AWAY = 12;

const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

/** ¿Empieza dentro de la ventana de esa jornada? */
const inside = (w: { from: Date; to: Date }) => (x: { startsAt: Date }) => x.startsAt >= w.from && x.startsAt < w.to;

const badDate = () => new ApiError(HttpStatus.BAD_REQUEST, 'BAD_DATE', 'La fecha no es válida.');

/**
 * Agenda del panel por día, semana y mes. El día es la JORNADA: horarios de las franjas que abren ese día + reservas
 * y bloqueos que empiezan dentro de la jornada (la madrugada de una franja nocturna queda en el día en que abrió).
 * Semana y mes salen del mismo armado, así cada día da lo mismo que pedirlo suelto.
 */
@Injectable()
export class PanelAgendaService {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(RecurringConflict) private readonly conflicts: Repository<RecurringConflict>,
    private readonly availability: AvailabilityService,
  ) {}

  async day(club: Club, date: string): Promise<AgendaDay> {
    if (!isValidLocalDate(date)) throw badDate();
    const [day] = await this.days(club, date, 1, new Date());
    return day;
  }

  /** Semana de lunes a domingo que contiene `date`. */
  async week(club: Club, date: string, now = new Date()) {
    if (!isValidLocalDate(date)) throw badDate();
    const today = this.availability.today(club, now);
    this.assertNear(date >= addLocalDays(today, -MAX_DAYS_AWAY) && date <= addLocalDays(today, MAX_DAYS_AWAY));
    const monday = addLocalDays(date, -((localDayOfWeek(date, club.timezone) + 6) % 7));
    return { from: monday, to: addLocalDays(monday, 6), days: await this.days(club, monday, 7, now) };
  }

  /** Cada día de `month` (YYYY-MM) con cuántos turnos y huecos libres tiene. */
  async month(club: Club, month: string, now = new Date()): Promise<MonthDay[]> {
    const first = `${month}-01`;
    if (!isValidLocalDate(first)) throw badDate();
    const away = monthIndex(first) - monthIndex(this.availability.today(club, now));
    this.assertNear(Math.abs(away) <= MAX_MONTHS_AWAY);
    const [y, m] = month.split('-').map(Number);
    const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const { range, windows, start, end } = await this.journeys(club, first, length, now);
    // Para contar alcanza con el inicio: sin clientes ni avisos de choque.
    const turns = await this.bookings.find({
      where: {
        clubId: club.id,
        kind: 'booking',
        status: In(COUNTED),
        startsAt: And(MoreThanOrEqual(start), LessThan(end)),
      },
      select: { id: true, startsAt: true },
    });
    return range.map((d, i) => ({
      date: d.date,
      bookings: turns.filter(inside(windows[i])).length,
      // Con ignoreLead, un horario no está disponible solo si está ocupado o ya empezó.
      free: d.courts.reduce((n, c) => n + c.slots.filter((s) => s.available).length, 0),
      open: d.courts.some((c) => c.slots.length > 0),
    }));
  }

  private assertNear(near: boolean) {
    if (!near) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'OUT_OF_RANGE',
        'La agenda se puede ver hasta un año para atrás y un año para adelante.',
      );
    }
  }

  /**
   * Horarios de `count` jornadas seguidas desde `from` y la ventana de cada una. Las ventanas son contiguas: termina
   * una donde empieza la siguiente, así ninguna reserva cae en dos días ni en ninguno.
   */
  private async journeys(club: Club, from: string, count: number, now: Date) {
    const range = await this.availability.range(club, from, count, { now, ignoreLead: true });
    const courts = range[0].courts.map((c) => c.court);
    const windows = range.map((d) => this.availability.journeyWindow(club, d.date, courts));
    return { range, windows, start: windows[0].from, end: windows[windows.length - 1].to };
  }

  /** `count` jornadas seguidas desde `from`, con dos consultas para todo el rango (reservas y avisos de choque). */
  private async days(club: Club, from: string, count: number, now: Date): Promise<AgendaDay[]> {
    const { range, windows, start, end } = await this.journeys(club, from, count, now);
    const [bookings, conflicts] = await Promise.all([
      this.bookings.find({
        where: { clubId: club.id, startsAt: And(MoreThanOrEqual(start), LessThan(end)) },
        relations: { customer: true },
        order: { startsAt: 'ASC' },
      }),
      this.conflicts.find({
        where: { clubId: club.id, resolved: false, startsAt: And(MoreThanOrEqual(start), LessThan(end)) },
        relations: { recurringBooking: { customer: true } },
      }),
    ]);
    return range.map((d, i) => ({
      date: d.date,
      courts: d.courts,
      bookings: bookings.filter(inside(windows[i])),
      conflicts: conflicts.filter(inside(windows[i])),
    }));
  }
}
