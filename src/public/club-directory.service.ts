import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { addLocalDays } from '@/availability/core/local-time';
import { Club } from '@/clubs/club.entity';
import { PROVINCES, type ProvinceCode } from '@/clubs/provinces';
import { Court } from '@/courts/court.entity';

/** Horarios libres que muestra cada tarjeta de la landing. */
export const DIRECTORY_SLOTS = 4;

/** Cuánto se reusa el directorio ya calculado. Al entrar al club se consulta la disponibilidad real. */
export const DIRECTORY_TTL_MS = 45_000;

export interface DirectorySlot {
  startsAt: string;
  sportCode: string;
}

export interface DirectoryClub {
  name: string;
  slug: string;
  address: string;
  city: string;
  /** Null si el equipo todavía no la cargó. */
  province: { code: ProvinceCode; name: (typeof PROVINCES)[ProvinceCode] } | null;
  timezone: string;
  sports: { code: string; name: string }[];
  /** Hoy en la zona del club (YYYY-MM-DD). */
  today: string;
  /** Próximos libres de hoy; si hoy no queda nada, el primero libre de mañana. Vacío si no hay ninguno. */
  slots: DirectorySlot[];
  /** Fecha local de `slots`: hoy o mañana. */
  slotsDate: string;
}

/**
 * Directorio público de la landing: los clubes que ya toman reservas (piloto y activos), en orden aleatorio en cada
 * pedido para que ningún club quede siempre primero.
 */
@Injectable()
export class ClubDirectoryService {
  /** Se guarda la promesa, no el resultado: las visitas que llegan juntas comparten el mismo cálculo. */
  private cached?: { at: number; clubs: Promise<DirectoryClub[]> };

  constructor(
    private readonly availability: AvailabilityService,
    @InjectRepository(Club) private readonly clubs: Repository<Club>,
    @InjectRepository(Court) private readonly courts: Repository<Court>,
  ) {}

  async list(now = new Date(), random: () => number = Math.random): Promise<DirectoryClub[]> {
    if (!this.cached || now.getTime() - this.cached.at >= DIRECTORY_TTL_MS) {
      const entry = { at: now.getTime(), clubs: this.compute(now) };
      this.cached = entry;
      entry.clubs.catch(() => {
        if (this.cached === entry) this.cached = undefined;
      });
    }
    return shuffle(await this.cached.clubs, random);
  }

  /** El directorio sin mezclar: el orden se sortea en cada respuesta. */
  private async compute(now: Date): Promise<DirectoryClub[]> {
    const clubs = await this.clubs.find({ where: { lifecycle: In(['pilot', 'active']) } });
    if (clubs.length === 0) return [];
    const courts = await this.courts.find({
      where: { clubId: In(clubs.map((c) => c.id)), active: true },
      relations: { sport: true },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
    // shortcut: dos lecturas de disponibilidad por club; con más de ~50 clubes conviene paginar.
    const listed = await Promise.all(
      clubs.map(async (club) => {
        const own = courts.filter((c) => c.clubId === club.id);
        if (own.length === 0) return null; // sin canchas no hay nada que reservar
        const sports = [
          ...new Map(own.map((c) => [c.sport.code, { code: c.sport.code, name: c.sport.name }])).values(),
        ];
        const today = this.availability.today(club, now);
        let slotsDate = today;
        let slots = await this.freeSlots(club, today, now, DIRECTORY_SLOTS);
        if (slots.length === 0 && club.bookingWindowDays >= 1) {
          slotsDate = addLocalDays(today, 1);
          slots = await this.freeSlots(club, slotsDate, now, 1);
        }
        return {
          name: club.name,
          slug: club.slug,
          address: club.address,
          city: club.city,
          province: club.province && { code: club.province, name: PROVINCES[club.province] },
          timezone: club.timezone,
          sports,
          today,
          slots,
          slotsDate,
        };
      }),
    );
    return listed.filter((c): c is DirectoryClub => c !== null);
  }

  /** Primeros `max` horarios libres del día calendario, sin repetir la hora (gana la primera cancha en orden). */
  private async freeSlots(club: Club, date: string, now: Date, max: number): Promise<DirectorySlot[]> {
    const days = await this.availability.calendarDay(club, date, { now });
    const byTime = new Map<number, DirectorySlot>();
    for (const { court, slots } of days) {
      for (const s of slots) {
        const t = s.startsAt.getTime();
        if (s.available && !byTime.has(t))
          byTime.set(t, { startsAt: s.startsAt.toISOString(), sportCode: court.sportCode });
      }
    }
    return [...byTime.entries()]
      .sort(([a], [b]) => a - b)
      .slice(0, max)
      .map(([, s]) => s);
  }
}

/** Fisher–Yates: cada orden con la misma probabilidad. */
export function shuffle<T>(items: T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
