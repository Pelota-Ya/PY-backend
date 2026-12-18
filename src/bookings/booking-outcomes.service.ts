import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, type FindOptionsWhere, In, IsNull, MoreThan, Not } from 'typeorm';
import type { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { CustomerTrustService } from '@/customers/customer-trust.service';
import { Booking, type BookingStatus } from './booking.entity';

/** "No vino" solo se puede marcar en un turno que ya empezó y de hasta 7 días atrás. */
export const NO_SHOW_MAX_AGE_DAYS = 7;

/** "Empezó" se puede marcar desde 15 min antes del turno (llegaron temprano y la cancha estaba libre). */
export const START_EARLY_MINUTES = 15;
/** Tolerancia para el reloj del celular del encargado: una hora "de ahora" que llega un poco adelantada se acepta. */
const CLOCK_SKEW_MS = 60_000;

const invalidStart = (message: string) => new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'INVALID_STARTED_AT', message);

const notActive = () =>
  new ApiError(HttpStatus.CONFLICT, 'NOT_ACTIVE', 'Este turno cambió de estado. Actualizá la agenda.');

const alreadyStarted = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'ALREADY_STARTED',
    'Ya marcaron que empezó. Deshacé "Empezó" para marcar "no vino".',
  );

/**
 * Lo que el encargado decide sobre un turno: si empezó, si el jugador vino o no, y si aprueba una reserva pendiente.
 * Todas las transiciones son condicionales (UPDATE … WHERE status = …): dos encargados a la vez no se pisan.
 */
@Injectable()
export class BookingOutcomesService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly trust: CustomerTrustService,
  ) {}

  /** Strike para el número: si era conocido vuelve a nuevo; con 2 en 90 días queda bloqueado para la web. */
  async markNoShow(club: Club, bookingId: string, now = new Date()) {
    const b = await this.find(this.ds.manager, club, bookingId);
    if (b.kind !== 'booking' || !b.customerId) {
      throw new ApiError(HttpStatus.BAD_REQUEST, 'NOT_A_BOOKING', 'Los bloqueos no tienen cliente.');
    }
    if (b.startsAt > now) {
      throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'NOT_STARTED', 'Todavía no empezó el turno.');
    }
    if (b.startedAt) throw alreadyStarted();
    if (now.getTime() - b.startsAt.getTime() > NO_SHOW_MAX_AGE_DAYS * 24 * 3600_000) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'TOO_OLD',
        `Solo se puede marcar "no vino" hasta ${NO_SHOW_MAX_AGE_DAYS} días después del turno.`,
      );
    }
    const customerId = b.customerId;
    // Mismo lock que la reserva web del número: no se cruza con una reserva que se está creando con el nivel viejo.
    return this.ds.transaction(async (em) => {
      await this.trust.lock(em, club.id, customerId);
      try {
        return await this.transition(
          em,
          club,
          b.id,
          ['confirmed', 'completed'],
          { status: 'no_show', noShowAt: now },
          // Si otro encargado marcó "Empezó" mientras tanto, no se pisa.
          { startedAt: IsNull() },
        );
      } catch (e) {
        const fresh = await this.find(em, club, b.id);
        throw fresh.startedAt ? alreadyStarted() : e;
      }
    });
  }

  /**
   * Deshace un "no vino" marcado por error. Queda como jugado: el turno ya empezó (no se puede marcar "no vino" antes),
   * así que no vuelve a ocupar la cancha ni puede chocar con algo cargado mientras tanto.
   */
  async markAttended(club: Club, bookingId: string) {
    await this.find(this.ds.manager, club, bookingId);
    return this.transition(this.ds.manager, club, bookingId, ['no_show'], { status: 'completed', noShowAt: null });
  }

  /**
   * "Empezó": guarda la hora real de inicio (sin hora = ahora; si ya estaba marcado, no la cambia). Con hora la corrige. Tiene que estar entre
   * 15 min antes del turno y ahora, sin pasar el fin del turno reservado. Cuenta como "vino".
   */
  async start(club: Club, bookingId: string, startedAt: Date | undefined, now = new Date()) {
    const b = await this.find(this.ds.manager, club, bookingId);
    if (b.kind !== 'booking') {
      throw new ApiError(HttpStatus.BAD_REQUEST, 'NOT_A_BOOKING', 'Los bloqueos no se empiezan.');
    }
    // Mismo tope que "no vino": no se reescribe la historia de turnos viejos.
    if (now.getTime() - b.startsAt.getTime() > NO_SHOW_MAX_AGE_DAYS * 24 * 3600_000) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'TOO_OLD',
        `Solo se puede marcar "Empezó" hasta ${NO_SHOW_MAX_AGE_DAYS} días después del turno.`,
      );
    }
    // Sin hora y ya empezado: otro encargado lo marcó antes (su agenda estaba al día). No se pisa su hora.
    if (!startedAt && b.startedAt && (b.status === 'confirmed' || b.status === 'completed')) {
      return this.ds.getRepository(Booking).findOneOrFail({ where: { id: b.id }, relations: { customer: true } });
    }
    const at = startedAt ?? now;
    if (at.getTime() > now.getTime() + CLOCK_SKEW_MS)
      throw invalidStart('La hora de inicio no puede ser en el futuro.');
    if (at.getTime() < b.startsAt.getTime() - START_EARLY_MINUTES * 60_000) {
      throw invalidStart(
        startedAt
          ? `No puede haber empezado más de ${START_EARLY_MINUTES} min antes del turno.`
          : `Todavía falta más de ${START_EARLY_MINUTES} min para este turno.`,
      );
    }
    if (at >= b.endsAt) throw invalidStart('Ese turno ya terminó.');
    if (b.endedAt && at > b.endedAt) throw invalidStart('No puede haber empezado después de que terminó.');
    const value = at > now ? now : at;
    // Solo si sigue a la hora que se validó: si otro encargado lo cambió de horario mientras tanto, no se marca.
    try {
      return await this.transition(
        this.ds.manager,
        club,
        b.id,
        ['confirmed', 'completed'],
        { startedAt: value },
        { startsAt: b.startsAt },
      );
    } catch (e) {
      const fresh = await this.ds.getRepository(Booking).findOneBy({ id: b.id });
      if (fresh && fresh.startsAt.getTime() !== b.startsAt.getTime())
        throw new ApiError(HttpStatus.CONFLICT, 'BOOKING_MOVED', 'Ese turno cambió de horario. Actualizá la agenda.');
      throw e;
    }
  }

  /** Deshace "Empezó" (se tocó por error): el turno vuelve a esperar y se puede marcar "no vino". */
  async unstart(club: Club, bookingId: string) {
    await this.find(this.ds.manager, club, bookingId);
    return this.transition(this.ds.manager, club, bookingId, ['confirmed', 'completed'], {
      startedAt: null,
      endedAt: null,
    });
  }

  /**
   * "Terminó": se fueron y la cancha quedó libre. Solo un turno que empezó. Si ya estaba marcado, devuelve la hora
   * guardada (dos encargados a la vez no se pisan). No cambia el turno reservado ni la disponibilidad.
   * En una cancha que arranca sola nadie marcó "Empezó": se guarda la hora del turno (jugaron, cuenta como "vino").
   */
  async end(club: Club, bookingId: string, now = new Date()): Promise<Booking> {
    const b = await this.find(this.ds.manager, club, bookingId);
    if (b.kind !== 'booking') {
      throw new ApiError(HttpStatus.BAD_REQUEST, 'NOT_A_BOOKING', 'Los bloqueos no se terminan.');
    }
    this.checkAge(b, now, 'Terminó');
    const autoStarted =
      !b.startedAt &&
      b.startsAt <= now &&
      (await this.ds.getRepository(Court).existsBy({ id: b.courtId, autoStart: true }));
    try {
      return await this.transition(
        this.ds.manager,
        club,
        b.id,
        ['confirmed', 'completed'],
        autoStarted
          ? { startedAt: b.startsAt, endedAt: now }
          : { endedAt: b.startedAt && now < b.startedAt ? b.startedAt : now },
        // Condiciones en el mismo UPDATE: si otro encargado deshizo "Empezó" o ya marcó "Terminó", no se pisa.
        autoStarted
          ? { startedAt: IsNull(), endedAt: IsNull(), startsAt: b.startsAt, courtId: b.courtId }
          : { startedAt: Not(IsNull()), endedAt: IsNull() },
      );
    } catch (e) {
      const fresh = await this.find(this.ds.manager, club, b.id);
      const active = fresh.status === 'confirmed' || fresh.status === 'completed';
      if (active && fresh.endedAt)
        return this.ds.getRepository(Booking).findOneOrFail({ where: { id: b.id }, relations: { customer: true } });
      if (active && !fresh.startedAt) {
        throw new ApiError(HttpStatus.CONFLICT, 'NOT_STARTED', 'Ese turno todavía no empezó: marcá "Empezó" primero.');
      }
      // Otro encargado marcó a qué hora empezaron mientras tanto: ahora es un "Terminó" común.
      if (active && autoStarted) return this.end(club, bookingId, now);
      throw e;
    }
  }

  /** Deshace "Terminó" (se tocó por error): el contador vuelve a verse. */
  async unend(club: Club, bookingId: string, now = new Date()) {
    const b = await this.find(this.ds.manager, club, bookingId);
    this.checkAge(b, now, 'Terminó');
    return this.transition(this.ds.manager, club, bookingId, ['confirmed', 'completed'], { endedAt: null });
  }

  /** Mismo tope que "no vino" y "Empezó": no se reescribe la historia de turnos viejos. */
  private checkAge(b: Booking, now: Date, action: string) {
    if (now.getTime() - b.startsAt.getTime() > NO_SHOW_MAX_AGE_DAYS * 24 * 3600_000) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'TOO_OLD',
        `Solo se puede marcar "${action}" hasta ${NO_SHOW_MAX_AGE_DAYS} días después del turno.`,
      );
    }
  }

  /** Se puede aprobar mientras el turno no empezó (aunque haya pasado el plazo, si el job todavía no la canceló). */
  async approve(club: Club, userId: string, bookingId: string, now = new Date()) {
    await this.find(this.ds.manager, club, bookingId);
    return this.transition(
      this.ds.manager,
      club,
      bookingId,
      ['pending_approval'],
      { status: 'confirmed', approvedAt: now, approvedByUserId: userId },
      { startsAt: MoreThan(now) },
    );
  }

  async reject(club: Club, userId: string, bookingId: string, now = new Date()) {
    await this.find(this.ds.manager, club, bookingId);
    return this.transition(this.ds.manager, club, bookingId, ['pending_approval'], {
      status: 'cancelled',
      cancelledAt: now,
      cancelledBy: 'club',
      cancelledByUserId: userId,
    });
  }

  private async find(em: EntityManager, club: Club, bookingId: string) {
    const b = await em.getRepository(Booking).findOneBy({ id: bookingId, clubId: club.id });
    if (!b) throw notFound('No encontramos esa reserva.');
    return b;
  }

  /** UPDATE condicional al estado (y a `extra`, por ejemplo que el turno no haya empezado). */
  private async transition(
    em: EntityManager,
    club: Club,
    id: string,
    from: BookingStatus[],
    patch: Partial<Booking>,
    extra: FindOptionsWhere<Booking> = {},
  ) {
    const repo = em.getRepository(Booking);
    const where = { ...extra, id, clubId: club.id, status: In(from) };
    const r = await repo.update(where, patch);
    if (r.affected !== 1) throw notActive();
    return repo.findOneOrFail({ where: { id }, relations: { customer: true } });
  }
}
