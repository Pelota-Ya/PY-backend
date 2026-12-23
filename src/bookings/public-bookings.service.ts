import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, MoreThan, Repository } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import type { Slot } from '@/availability/core/slots';
import type { Club } from '@/clubs/club.entity';
import { ApiError, isApiError, notFound } from '@/common/api-error';
import { generateManageToken, hashToken } from '@/common/tokens';
import { Court } from '@/courts/court.entity';
import { activeLimitFor } from '@/customers/core/trust';
import { CustomerTrustService, webBookingLimitReached } from '@/customers/customer-trust.service';
import { CustomersService } from '@/customers/customers.service';
import { ACTIVE_STATUSES, APPROVAL_DEADLINE_HOURS, Booking } from './booking.entity';
import { cancelIfActive, insertBooking, slotTaken } from './booking-insert';

/** El link de gestión deja de funcionar 7 días después del turno (no exponer datos para siempre). */
const TOKEN_TTL_AFTER_END_MS = 7 * 24 * 3600_000;

/** shortcut: "Mis turnos" trae los últimos 50 sin paginar; paginar cuando un jugador tenga más. */
const PLAYER_BOOKINGS_MAX = 50;

/** Solo quien acaba de reservar por la web suma el turno a su cuenta: un link viejo o compartido no alcanza. */
const LINK_WINDOW_MS = 30 * 60_000;

const VIEW_RELATIONS = { court: { sport: true }, club: true, customer: true } as const;

export interface CreatePublicBookingInput {
  courtId: string;
  startsAt: Date;
  name: string;
  phone: string;
  /** Pide este horario todas las semanas (lo aprueba el club). */
  wantsRecurring?: boolean;
}

@Injectable()
export class PublicBookingsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(Court) private readonly courts: Repository<Court>,
    private readonly availability: AvailabilityService,
    private readonly customers: CustomersService,
    private readonly trust: CustomerTrustService,
  ) {}

  async create(club: Club, input: CreatePublicBookingInput, now = new Date()) {
    const requested = await this.courts.findOneBy({ id: input.courtId, clubId: club.id, active: true });
    if (!requested) throw notFound('No encontramos esa cancha.');
    const candidates = await this.candidates(club, requested);
    // El precio que vio el jugador: solo se lo pasa a otra cancha si cuesta lo mismo.
    const shownPrice = club.playersChooseCourt
      ? null
      : (await this.availability.findOffered(club, requested.id, input.startsAt, now))?.price;
    let firstError: ApiError | null = null;
    // shortcut: cada intento recalcula el día de todas las canchas; con pocas canchas por club no pesa, calcularlo una vez si crece.
    for (const court of candidates) {
      try {
        // Chequeo previo solo para dar un buen mensaje; la garantía real es la constraint.
        const slot = await this.availability.resolveSlot(club, court, input.startsAt, now);
        if (court.id !== requested.id && slot.price !== shownPrice) continue;
        return await this.insert(club, court, slot, input, now);
      } catch (e) {
        // Ocupada (o no se ofrece en esa cancha): prueba la siguiente. Lo demás (tope, anticipación) vale para todas.
        if (!isApiError(e, 'SLOT_TAKEN', 'SLOT_NOT_OFFERED')) throw e;
        if (!firstError || isApiError(e, 'SLOT_TAKEN')) firstError = e;
      }
    }
    throw firstError ?? slotTaken();
  }

  /**
   * Canchas donde puede caer la reserva. Si el club deja elegir, solo la pedida. Si no, la primera libre del mismo
   * deporte y duración, en el orden del club: la pedida sirve solo para saber deporte, duración y precio.
   */
  private candidates(club: Club, requested: Court): Promise<Court[]> | Court[] {
    if (club.playersChooseCourt) return [requested];
    return this.courts.find({
      where: { clubId: club.id, active: true, sportCode: requested.sportCode, slotMinutes: requested.slotMinutes },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
  }

  private async insert(club: Club, court: Court, slot: Slot, input: CreatePublicBookingInput, now: Date) {
    // Después de validar el horario (no se crean clientes por pedidos inválidos); si se reintenta, es idempotente.
    const customer = await this.customers.upsertByPhone(club.id, input.name, input.phone, { overwriteName: false });

    const { token, hash } = generateManageToken();
    const booking = await insertBooking(
      this.ds,
      {
        clubId: club.id,
        courtId: court.id,
        customerId: customer.id,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        price: slot.price,
        kind: 'booking',
        source: 'web',
        submittedName: input.name.trim(),
        manageTokenHash: hash,
        recurringRequest: input.wantsRecurring ? 'pending' : null,
      },
      club.name,
      // Nivel de confianza y tope dentro de la transacción, con lock del cliente: dos POST simultáneos no lo superan.
      async (em) => {
        await this.trust.lock(em, club.id, customer.id);
        const { tier } = await this.trust.trustOf(club.id, customer.id, now, em);
        // Bloqueado o sobre el tope: misma respuesta (no revelar el estado de un número a un tercero).
        if (tier === 'blocked') throw webBookingLimitReached();

        const limit = activeLimitFor(tier, club);
        if (limit !== null) {
          // Solo reservas WEB: los turnos que carga el club (manuales, fijos) no consumen el tope.
          const active = await em.getRepository(Booking).count({
            where: { customerId: customer.id, source: 'web', status: In(ACTIVE_STATUSES), startsAt: MoreThan(now) },
          });
          if (active >= limit) throw webBookingLimitReached();
        }
        // Un turno que empieza antes del plazo de aprobación no puede quedar pendiente (el job lo cancelaría enseguida):
        // se confirma y cuenta para el tope como cualquier otra.
        const approvalDeadline = slot.startsAt.getTime() - APPROVAL_DEADLINE_HOURS * 3600_000;
        const pending = tier === 'new' && club.requireApprovalForNew && approvalDeadline > now.getTime();
        return { status: pending ? 'pending_approval' : 'confirmed', customerTier: tier };
      },
    );
    return { manageToken: token, booking: await this.loadView(booking.id) };
  }

  async findByToken(token: string, now = new Date()) {
    const b = await this.bookings.findOne({
      where: { manageTokenHash: hashToken(token) },
      relations: VIEW_RELATIONS,
    });
    if (!b || now.getTime() > b.endsAt.getTime() + TOKEN_TTL_AFTER_END_MS)
      throw notFound('No encontramos esa reserva.');
    return b;
  }

  async cancelByToken(token: string, now = new Date()) {
    return this.cancel(await this.findByToken(token, now), now);
  }

  /** Los turnos guardados en la cuenta del jugador, de todos los clubes, del más nuevo al más viejo. */
  listByPlayer(playerId: string) {
    return this.bookings.find({
      where: { playerId },
      relations: VIEW_RELATIONS,
      order: { startsAt: 'DESC' },
      take: PLAYER_BOOKINGS_MAX,
    });
  }

  /** Suma a la cuenta un turno del que se tiene el link. Si ya es de otra cuenta no se lo saca. */
  async linkToPlayer(token: string, playerId: string, now = new Date()) {
    const b = await this.findByToken(token, now);
    if (b.playerId === playerId) return b;
    if (b.source !== 'web' || now.getTime() - b.createdAt.getTime() > LINK_WINDOW_MS)
      throw notFound('No encontramos esa reserva.');
    const { affected } = await this.bookings.update({ id: b.id, playerId: IsNull() }, { playerId });
    if (!affected) throw notFound('No encontramos esa reserva.');
    return b;
  }

  async cancelByPlayer(id: string, playerId: string, now = new Date()) {
    const b = await this.bookings.findOne({ where: { id, playerId }, relations: VIEW_RELATIONS });
    if (!b) throw notFound('No encontramos esa reserva.');
    return this.cancel(b, now);
  }

  private async cancel(b: Booking, now: Date) {
    if (!ACTIVE_STATUSES.includes(b.status))
      throw new ApiError(HttpStatus.CONFLICT, 'NOT_ACTIVE', 'Esta reserva ya no está activa.');
    // La política de cancelación es para turnos confirmados: una pendiente se puede soltar siempre.
    const limit = new Date(b.startsAt.getTime() - b.club.cancellationHours * 3600_000);
    if (b.status === 'confirmed' && now > limit) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'TOO_LATE_TO_CANCEL',
        `Solo se puede cancelar online hasta ${b.club.cancellationHours} h antes. Escribile al club.`,
      );
    }
    await cancelIfActive(this.ds, b.id, 'customer', now);
    return this.loadView(b.id);
  }

  private loadView(id: string) {
    return this.bookings.findOneOrFail({
      where: { id },
      relations: VIEW_RELATIONS,
    });
  }
}
