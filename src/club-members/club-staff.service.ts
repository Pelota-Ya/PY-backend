import { HttpStatus, Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { type Actor, audit } from '@/admin/admin-audit.entity';
import { PasswordLinkService } from '@/auth/password-link/password-link.service';
import { ApiError, isPgError, notFound, PG } from '@/common/api-error';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { normalizeOrFail } from '@/customers/customers.service';
import { User } from '@/users/user.entity';

/** Encargados por club: alcanza para cualquier club y frena cargas por error. */
export const MAX_STAFF = 10;

export interface MemberView {
  id: string;
  userId: string;
  name: string;
  email: string;
  phone: string | null;
  role: ClubMember['role'];
  /** `invited`: todavía no eligió su contraseña. */
  status: 'active' | 'invited';
  /** Ve el Resumen. El dueño siempre. */
  canSeeStats: boolean;
  lastActiveAt: Date | null;
}

const conflict = (code: string, message: string) => new ApiError(HttpStatus.CONFLICT, code, message);
const emailTaken = () =>
  conflict('EMAIL_TAKEN', 'Esa persona ya tiene cuenta en Pelota Ya. Escribinos por WhatsApp y la sumamos al club.');

/**
 * Encargados (staff) del club: los invita y los quita el dueño desde el panel.
 * Manejan la agenda; precios y ajustes son del dueño.
 */
@Injectable()
export class ClubStaffService {
  constructor(
    private readonly ds: DataSource,
    private readonly passwordLinks: PasswordLinkService,
  ) {}

  async list(clubId: string): Promise<MemberView[]> {
    const members = await this.ds
      .getRepository(ClubMember)
      .createQueryBuilder('m')
      .innerJoin('m.user', 'u')
      .addSelect(['u.id', 'u.name', 'u.email', 'u.phone', 'u.passwordHash'])
      .where('m.clubId = :clubId', { clubId })
      .orderBy("m.role = 'owner'", 'DESC')
      .addOrderBy('m.createdAt', 'ASC')
      .getMany();
    return members.map(view);
  }

  /**
   * Suma un encargado con un email nuevo: crea la cuenta sin contraseña y devuelve el link para que la elija. Un email
   * que ya tiene cuenta no se suma desde el panel (lo hace el equipo, después de confirmar con la persona): si no, un
   * dueño podría quedarse con la cuenta de alguien de otro club, o ver su nombre y celular.
   */
  async invite(
    clubId: string,
    dto: { name: string; email: string; phone?: string },
    actor: Actor,
    now = new Date(),
  ): Promise<{ member: MemberView; link: { token: string; expiresAt: Date } }> {
    const email = dto.email.toLowerCase();
    const phone = dto.phone ? normalizeOrFail(dto.phone) : null;
    return this.ds.transaction(async (em) => {
      // Lock del club: dos invitaciones a la vez no pasan juntas el tope.
      await em.findOne(Club, { where: { id: clubId }, lock: { mode: 'pessimistic_write' } });
      if ((await em.countBy(ClubMember, { clubId, role: 'staff' })) >= MAX_STAFF) {
        throw conflict('STAFF_LIMIT', `El club ya tiene ${MAX_STAFF} encargados. Quitá uno para sumar otro.`);
      }
      const existing = await em.createQueryBuilder(User, 'u').where('lower(u.email) = :email', { email }).getOne();
      if (existing && (await em.existsBy(ClubMember, { clubId, userId: existing.id }))) {
        throw conflict('ALREADY_MEMBER', 'Esa persona ya es parte del club.');
      }
      // Un solo mensaje para cualquier cuenta existente (equipo, dada de baja, de otro club): no dice cuál es.
      if (existing) throw emailTaken();
      const user = await em
        .save(User, em.create(User, { email, name: dto.name, phone, passwordHash: null }))
        .catch((e: unknown) => {
          throw isPgError(e, PG.UNIQUE_VIOLATION) ? emailTaken() : e;
        });
      const member = await em.save(ClubMember, em.create(ClubMember, { clubId, userId: user.id, role: 'staff' }));
      const link = await this.passwordLinks.create(user.id, now, em);
      await audit(em, actor, { action: 'staff_invited', clubId, detail: { userId: user.id, email } });
      member.user = user;
      return { member: view(member), link };
    });
  }

  /**
   * Link nuevo (venció o se perdió). Solo mientras el encargado no eligió su contraseña y solo si la cuenta es únicamente
   * de este club: si no, un dueño podría quedarse con la cuenta de alguien.
   */
  async newLink(clubId: string, memberId: string, actor: Actor, now = new Date()) {
    return this.ds.transaction(async (em) => {
      const member = await this.staffMember(em, clubId, memberId);
      if (member.user.passwordHash) {
        throw conflict(
          'ALREADY_ACTIVE',
          'Ya eligió su contraseña. Si se la olvidó, escribinos por WhatsApp y le mandamos un link.',
        );
      }
      if ((await em.countBy(ClubMember, { userId: member.userId })) > 1) {
        throw conflict('SHARED_ACCOUNT', 'Esa cuenta también es de otro club. Escribinos por WhatsApp.');
      }
      const link = await this.passwordLinks.create(member.userId, now, em);
      await audit(em, actor, { action: 'staff_link_created', clubId, detail: { userId: member.userId } });
      return link;
    });
  }

  /**
   * Quita al encargado. Pierde el acceso en el momento: ClubAccessGuard mira la membresía en cada request. Si no queda en
   * ningún club, se cierran sus sesiones; y si nunca eligió su contraseña, se borra la cuenta (con su link), así no
   * quedan cuentas huérfanas con el email reservado.
   */
  async remove(clubId: string, memberId: string, actor: Actor): Promise<void> {
    await this.ds.transaction(async (em) => {
      const member = await this.staffMember(em, clubId, memberId);
      await em.delete(ClubMember, { id: member.id });
      if (!(await em.existsBy(ClubMember, { userId: member.userId }))) {
        if (!member.user.passwordHash) await em.delete(User, { id: member.userId });
        else
          await em.update(
            User,
            { id: member.userId },
            { passwordLinkHash: null, passwordLinkExpiresAt: null, sessionVersion: () => 'session_version + 1' },
          );
      }
      await audit(em, actor, {
        action: 'staff_removed',
        clubId,
        detail: { userId: member.userId, email: member.user.email },
      });
    });
  }

  /** El dueño decide si un encargado ve el Resumen (ingresos y métricas). Corre en el próximo request del encargado. */
  async setStatsAccess(clubId: string, memberId: string, canSeeStats: boolean, actor: Actor): Promise<MemberView> {
    return this.ds.transaction(async (em) => {
      const member = await this.staffMember(em, clubId, memberId);
      if (member.canSeeStats !== canSeeStats) {
        await em.update(ClubMember, { id: member.id }, { canSeeStats });
        await audit(em, actor, {
          action: 'staff_stats_access',
          clubId,
          detail: { userId: member.userId, canSeeStats },
        });
      }
      return view({ ...member, canSeeStats });
    });
  }

  /** Solo encargados: a un dueño lo saca el equipo desde el admin. */
  private async staffMember(em: EntityManager, clubId: string, memberId: string) {
    const member = await em
      .createQueryBuilder(ClubMember, 'm')
      .innerJoinAndSelect('m.user', 'u')
      .addSelect('u.passwordHash')
      .where('m.id = :memberId AND m.clubId = :clubId', { memberId, clubId })
      .setLock('pessimistic_write', undefined, ['m'])
      .getOne();
    if (!member) throw notFound('No encontramos a esa persona en el club.');
    if (member.role !== 'staff')
      throw conflict('NOT_STAFF', 'A un dueño no se lo puede cambiar ni quitar desde el panel.');
    return member;
  }
}

function view(m: ClubMember): MemberView {
  return {
    id: m.id,
    userId: m.userId,
    name: m.user.name,
    email: m.user.email,
    phone: m.user.phone,
    role: m.role,
    status: m.user.passwordHash ? 'active' : 'invited',
    canSeeStats: m.role === 'owner' || m.canSeeStats,
    lastActiveAt: m.lastActiveAt,
  };
}
