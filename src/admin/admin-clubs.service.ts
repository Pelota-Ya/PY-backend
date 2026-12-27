import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { DataSource, type EntityManager } from 'typeorm';
import { BCRYPT_ROUNDS } from '@/auth/auth.service';
import { PasswordLinkService } from '@/auth/password-link/password-link.service';
import { Club, type ClubLifecycle } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ApiError, isPgError, notFound, PG } from '@/common/api-error';
import { normalizeOrFail } from '@/customers/customers.service';
import type { CreateCourtDto } from '@/courts/court.dto';
import { CourtEditorService } from '@/courts/court-editor.service';
import { User } from '@/users/user.entity';
import type { ClubDataDto, CreateClubDto, OwnerDto, UpdateClubDto, UpdateCourtDto } from './admin-clubs.dto';
import { type Actor, audit } from './admin-audit.entity';

const MIN_PASSWORD = 8;

const bad = (code: string, message: string) => new ApiError(HttpStatus.BAD_REQUEST, code, message);
const conflict = (code: string, message: string) => new ApiError(HttpStatus.CONFLICT, code, message);

/** Alta y edición de clubes por el equipo. Cada cambio se audita en su misma transacción. */
@Injectable()
export class AdminClubsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly courts: CourtEditorService,
    private readonly passwordLinks: PasswordLinkService,
  ) {}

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

  /**
   * Link para que un dueño elija su contraseña (alta sin contraseña u olvido). Equivale a resetearla: va con motivo
   * y se audita sin el link. Anula el link anterior.
   */
  async createPasswordLink(clubId: string, userId: string, reason: string, actor: Actor) {
    return this.ds.transaction(async (em) => {
      const owner = await em.findOne(ClubMember, {
        where: { clubId, userId, role: 'owner' },
        relations: { user: true },
      });
      if (!owner) throw notFound('Ese usuario no es dueño de este club.');
      if (owner.user.platformRole) {
        throw conflict(
          'OWNER_IS_TEAM',
          'Es una cuenta del equipo: entra al admin con su contraseña y el código de la app.',
        );
      }
      if (!owner.user.active)
        throw conflict('OWNER_INACTIVE', 'Ese dueño está dado de baja: no puede elegir contraseña.');
      const link = await this.passwordLinks.create(userId, new Date(), em);
      const { name, email, phone } = owner.user;
      await audit(em, actor, {
        action: 'password_link_created',
        clubId,
        reason,
        detail: { userId, email, expiresAt: link.expiresAt },
      });
      return { ...link, owner: { name, phone } };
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
    if (!exists && password && password.length < MIN_PASSWORD) {
      throw bad('OWNER_PASSWORD', `La contraseña del dueño necesita al menos ${MIN_PASSWORD} caracteres.`);
    }
    if (exists && password) {
      throw bad('OWNER_EXISTS', 'Ese email ya tiene usuario. Borrá esta contraseña para sumarlo al club.');
    }
    return {
      isNew: !exists,
      name: o.name,
      email,
      phone: o.phone
        ? normalizeOrFail(o.phone, 'OWNER_PHONE', 'Revisá el celular del dueño: tiene que ser un número argentino.')
        : null,
      // Sin contraseña: el dueño la elige con el link que le manda el equipo.
      passwordHash: !exists && password ? await bcrypt.hash(password, BCRYPT_ROUNDS) : null,
    };
  }

  /** Si el email ya tiene usuario, se lo suma a este club sin tocarle el nombre (la contraseña, ver resetPassword). */
  private async attachOwner(
    em: EntityManager,
    clubId: string,
    o: Awaited<ReturnType<AdminClubsService['prepareOwner']>>,
    actor: Actor,
  ) {
    let user = await em.createQueryBuilder(User, 'u').where('lower(u.email) = :email', { email: o.email }).getOne();
    const { isNew, ...fields } = o;
    if (!user) {
      if (!isNew) throw conflict('OWNER_CHANGED', 'Ese usuario se acaba de borrar. Probá de nuevo.');
      user = await em.save(em.create(User, fields));
    }
    // Sumarlo dos veces no es un cambio: sin esto decía "Dueño agregado" y dejaba otra entrada en la auditoría.
    if (await em.existsBy(ClubMember, { userId: user.id, clubId, role: 'owner' }))
      throw conflict('OWNER_ALREADY_IN_CLUB', 'Ese email ya es dueño de este club.');
    if (!user.phone && o.phone) await em.update(User, { id: user.id }, { phone: o.phone });
    // Una cuenta que no es dueña de ningún club la pudo crear otro dueño (al invitar un encargado), que entonces sabe su
    // contraseña: se la borramos y cerramos sus sesiones, y la elige con el link que le manda el equipo.
    const resetPassword = !isNew && !(await em.existsBy(ClubMember, { userId: user.id, role: 'owner' }));
    if (resetPassword) {
      await em.update(
        User,
        { id: user.id },
        {
          passwordHash: null,
          passwordLinkHash: null,
          passwordLinkExpiresAt: null,
          sessionVersion: () => 'session_version + 1',
        },
      );
    }
    await em.upsert(ClubMember, { userId: user.id, clubId, role: 'owner' }, ['userId', 'clubId']);
    await audit(em, actor, {
      action: 'club_owner_added',
      clubId,
      detail: { userId: user.id, email: user.email, newUser: isNew, withPassword: !!o.passwordHash, resetPassword },
    });
  }

  async addCourt(clubId: string, dto: CreateCourtDto, actor: Actor): Promise<void> {
    await this.ds.transaction(async (em) => {
      const court = await this.courts.create(em, clubId, dto);
      if (!court) return; // reintento de un alta que sí se guardó
      const { id: _id, ...detail } = dto;
      await audit(em, actor, { action: 'court_created', clubId, detail: { courtId: court.id, ...detail } });
    });
  }

  /** Reemplaza los horarios. Los turnos ya reservados conservan su precio y su hora. */
  async updateCourt(
    clubId: string,
    courtId: string,
    { reason, active, ...dto }: UpdateCourtDto,
    actor: Actor,
  ): Promise<void> {
    await this.ds.transaction(async (em) => {
      // El equipo carga lo que le pide el club: no frena por turnos que quedan afuera del horario.
      const { before } = await this.courts.update(em, clubId, courtId, dto, { active, confirmOutside: true });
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
  ...(d.province && { province: d.province }),
  phone: d.phone
    ? normalizeOrFail(d.phone, 'CLUB_PHONE', 'Revisá el WhatsApp del club: tiene que ser un número argentino.')
    : null,
  cancellationHours: d.cancellationHours,
  notes: d.notes ?? null,
});

function slugTaken(e: unknown): never {
  if (isPgError(e, PG.UNIQUE_VIOLATION) && (e as { constraint?: string }).constraint === 'clubs_slug_key') {
    throw conflict('SLUG_TAKEN', 'Ese link ya lo usa otro club. Probá con otro.');
  }
  throw e;
}
