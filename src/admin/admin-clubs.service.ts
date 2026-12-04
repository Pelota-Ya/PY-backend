import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { DataSource, type EntityManager, In, MoreThan } from 'typeorm';
import { BCRYPT_ROUNDS } from '@/auth/auth.service';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { Club, type ClubLifecycle } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiError, isPgError, notFound, PG } from '@/common/api-error';
import { normalizeOrFail } from '@/customers/customers.service';
import { expandSchedule, overlappingDay, ruleMinutes } from '@/courts/core/schedule';
import { Court } from '@/courts/court.entity';
import { PriceRule } from '@/courts/price-rule.entity';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { User } from '@/users/user.entity';
import type {
  ClubDataDto,
  CourtDto,
  CreateClubDto,
  CreateCourtDto,
  OwnerDto,
  UpdateClubDto,
  UpdateCourtDto,
} from './admin-clubs.dto';
import { type Actor, audit } from './admin-audit.entity';

const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MIN_PASSWORD = 8;

const bad = (code: string, message: string) => new ApiError(HttpStatus.BAD_REQUEST, code, message);
const conflict = (code: string, message: string) => new ApiError(HttpStatus.CONFLICT, code, message);

/** Alta y edición de clubes por el equipo. Cada cambio se audita en su misma transacción. */
@Injectable()
export class AdminClubsService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async create(dto: CreateClubDto, actor: Actor): Promise<string> {
    // Reintento de un alta que sí se guardó (se cortó la señal antes de la respuesta).
    if (await this.ds.getRepository(Club).existsBy({ id: dto.id })) return dto.id;
    const owner = dto.owner && (await this.prepareOwner(dto.owner));
    return this.ds
      .transaction(async (em) => {
        const club = await em.save(em.create(Club, { id: dto.id, ...clubFields(dto), lifecycle: 'onboarding' }));
        await audit(em, actor, { action: 'club_created', clubId: club.id, detail: clubFields(dto) });
        if (owner) await this.attachOwner(em, club.id, owner, actor);
        return club.id;
      })
      .catch(slugTaken);
  }

  async update(id: string, { reason, ...dto }: UpdateClubDto, actor: Actor): Promise<void> {
    await this.ds
      .transaction(async (em) => {
        const club = await em
          .createQueryBuilder(Club, 'c')
          .addSelect('c.notes')
          .setLock('pessimistic_write')
          .where({ id })
          .getOne();
        if (!club) throw notFound('No encontramos ese club.');
        const after = clubFields(dto);
        const before = Object.fromEntries(Object.keys(after).map((k) => [k, club[k as keyof Club]]));
        await em.update(Club, { id }, after);
        await audit(em, actor, { action: 'club_updated', clubId: id, reason, detail: { before, after } });
      })
      .catch(slugTaken);
  }

  async setLifecycle(id: string, lifecycle: ClubLifecycle, reason: string, actor: Actor): Promise<void> {
    await this.ds.transaction(async (em) => {
      const club = await em.findOne(Club, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!club) throw notFound('No encontramos ese club.');
      await em.update(Club, { id }, { lifecycle });
      const detail = { before: club.lifecycle, after: lifecycle };
      await audit(em, actor, { action: 'club_lifecycle', clubId: id, reason, detail });
    });
  }

  async addOwner(clubId: string, dto: OwnerDto, actor: Actor): Promise<void> {
    const owner = await this.prepareOwner(dto);
    await this.ds.transaction(async (em) => {
      if (!(await em.existsBy(Club, { id: clubId }))) throw notFound('No encontramos ese club.');
      await this.attachOwner(em, clubId, owner, actor);
    });
  }

  /** Valida y hashea ANTES de abrir la transacción (bcrypt es lento a propósito). */
  private async prepareOwner({ password, ...o }: OwnerDto) {
    const email = o.email.toLowerCase();
    const exists = await this.ds
      .getRepository(User)
      .createQueryBuilder('u')
      .where('lower(u.email) = :email', { email })
      .getExists();
    if (!exists && (password?.length ?? 0) < MIN_PASSWORD) {
      throw bad('OWNER_PASSWORD', `La contraseña del dueño necesita al menos ${MIN_PASSWORD} caracteres.`);
    }
    if (exists && password) {
      throw bad(
        'OWNER_EXISTS',
        'Ese email ya tiene usuario y entra con su contraseña de siempre. Borrá esta contraseña para sumarlo al club.',
      );
    }
    return {
      name: o.name,
      email,
      phone: o.phone
        ? normalizeOrFail(o.phone, 'OWNER_PHONE', 'Revisá el celular del dueño: tiene que ser un número argentino.')
        : null,
      passwordHash: exists ? null : await bcrypt.hash(password!, BCRYPT_ROUNDS),
    };
  }

  /** Si el email ya tiene usuario (dueño de otro club), se lo suma a este sin tocarle nombre ni contraseña. */
  private async attachOwner(
    em: EntityManager,
    clubId: string,
    o: Awaited<ReturnType<AdminClubsService['prepareOwner']>>,
    actor: Actor,
  ) {
    let user = await em.createQueryBuilder(User, 'u').where('lower(u.email) = :email', { email: o.email }).getOne();
    if (!user) {
      if (!o.passwordHash) throw conflict('OWNER_CHANGED', 'Ese usuario se acaba de borrar. Probá de nuevo.');
      user = await em.save(em.create(User, { ...o, passwordHash: o.passwordHash }));
    }
    // Sumarlo dos veces no es un cambio: sin esto decía "Dueño agregado" y dejaba otra entrada en la auditoría.
    if (await em.existsBy(ClubMember, { userId: user.id, clubId, role: 'owner' }))
      throw conflict('OWNER_ALREADY_IN_CLUB', `${user.name} ya es dueño de este club.`);
    if (!user.phone && o.phone) await em.update(User, { id: user.id }, { phone: o.phone });
    await em.upsert(ClubMember, { userId: user.id, clubId, role: 'owner' }, ['userId', 'clubId']);
    await audit(em, actor, {
      action: 'club_owner_added',
      clubId,
      detail: { userId: user.id, email: user.email, newUser: !!o.passwordHash },
    });
  }

  async addCourt(clubId: string, { id, ...dto }: CreateCourtDto, actor: Actor): Promise<void> {
    const rules = courtRules(dto);
    await this.ds.transaction(async (em) => {
      // Lock del club: dos altas simultáneas no quedan con el mismo orden.
      if (!(await em.findOne(Club, { where: { id: clubId }, lock: { mode: 'pessimistic_write' } })))
        throw notFound('No encontramos ese club.');
      if (await em.existsBy(Court, { id, clubId })) return; // reintento de un alta que sí se guardó
      const sortOrder = (await em.countBy(Court, { clubId })) + 1;
      const court = await em.save(em.create(Court, { id, clubId, sortOrder, ...courtFields(dto) }));
      await em.insert(
        PriceRule,
        rules.map((r) => ({ ...r, courtId: court.id })),
      );
      await audit(em, actor, { action: 'court_created', clubId, detail: { courtId: court.id, ...dto } });
    });
  }

  /** Reemplaza los horarios. Los turnos ya reservados conservan su precio y su hora. */
  async updateCourt(
    clubId: string,
    courtId: string,
    { reason, active, ...dto }: UpdateCourtDto,
    actor: Actor,
  ): Promise<void> {
    const rules = courtRules(dto);
    await this.ds.transaction(async (em) => {
      const court = await em.findOne(Court, { where: { id: courtId, clubId }, lock: { mode: 'pessimistic_write' } });
      if (!court) throw notFound('No encontramos esa cancha.');
      if (court.active && !active) {
        const upcoming = { courtId, status: In(ACTIVE_STATUSES), endsAt: MoreThan(new Date()) };
        // Un turno fijo seguiría creando reservas en una cancha que la agenda ya no muestra.
        if (
          (await em.existsBy(Booking, upcoming)) ||
          (await em.existsBy(RecurringBooking, { courtId, active: true }))
        ) {
          throw conflict(
            'COURT_HAS_BOOKINGS',
            'La cancha tiene turnos por jugar o turnos fijos. Cancelalos antes de desactivarla.',
          );
        }
      }
      const before = { ...court, schedule: await em.findBy(PriceRule, { courtId }) };
      await em.update(Court, { id: courtId }, { ...courtFields(dto), active });
      await em.delete(PriceRule, { courtId });
      await em.insert(
        PriceRule,
        rules.map((r) => ({ ...r, courtId })),
      );
      await audit(em, actor, {
        action: 'court_updated',
        clubId,
        reason,
        detail: { before, after: { ...dto, active } },
      });
    });
  }
}

const clubFields = (d: ClubDataDto) => ({
  name: d.name,
  slug: d.slug,
  address: d.address,
  city: d.city,
  phone: d.phone
    ? normalizeOrFail(d.phone, 'CLUB_PHONE', 'Revisá el WhatsApp del club: tiene que ser un número argentino.')
    : null,
  cancellationHours: d.cancellationHours,
  notes: d.notes ?? null,
});

const courtFields = (d: CourtDto) => ({
  name: d.name,
  description: d.description ?? null,
  sportCode: d.sportCode,
  slotMinutes: d.slotMinutes,
});

function courtRules(d: CourtDto) {
  if (d.schedule.some((b) => b.startMinute === b.endMinute))
    throw bad('BAD_SCHEDULE', 'Un horario empieza y termina a la misma hora.');
  if (d.schedule.some((b) => ruleMinutes(b) < d.slotMinutes))
    throw bad('BAD_SCHEDULE', 'Hay un horario más corto que un turno.');
  const rules = expandSchedule(d.schedule);
  const day = overlappingDay(rules);
  if (day !== null) throw bad('SCHEDULE_OVERLAP', `Hay dos horarios que se pisan el ${DAYS[day]}.`);
  return rules;
}

function slugTaken(e: unknown): never {
  if (isPgError(e, PG.UNIQUE_VIOLATION) && (e as { constraint?: string }).constraint === 'clubs_slug_key') {
    throw conflict('SLUG_TAKEN', 'Ese link ya lo usa otro club. Probá con otro.');
  }
  throw e;
}
