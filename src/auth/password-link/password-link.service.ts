import { HttpStatus, Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { DataSource, type EntityManager } from 'typeorm';
import { audit } from '@/admin/admin-audit.entity';
import { ApiError } from '@/common/api-error';
import { ClubMember } from '@/clubs/club-member.entity';
import { User } from '@/users/user.entity';
import { BCRYPT_ROUNDS, clearLoginFailures } from '../auth.service';
import { hashLinkToken, isLinkTokenShaped, newLinkToken } from './password-link';

/** Vencido, ya usado, anulado por uno nuevo o inventado: el mismo error, sin decir cuál. */
export const linkInvalid = () =>
  new ApiError(HttpStatus.GONE, 'LINK_INVALID', 'Este link ya no sirve. Pedinos uno nuevo por WhatsApp.');

/** Link de un solo uso para que un usuario elija su contraseña sin que nadie del equipo la conozca. */
@Injectable()
export class PasswordLinkService {
  constructor(private readonly ds: DataSource) {}

  /** Crea el link del usuario y anula el anterior, si había. `em`: la transacción de quien lo audita. */
  async create(
    userId: string,
    now = new Date(),
    em: EntityManager = this.ds.manager,
  ): Promise<{ token: string; expiresAt: Date }> {
    const { token, hash, expiresAt } = newLinkToken(now);
    await em.update(User, { id: userId }, { passwordLinkHash: hash, passwordLinkExpiresAt: expiresAt });
    return { token, expiresAt };
  }

  /** Para la pantalla del link: a quién saludar. No lo gasta (las vistas previas de WhatsApp lo abren). */
  async preview(token: string, now = new Date()): Promise<{ name: string; clubName: string | null }> {
    const user = await this.find(this.ds.manager, token, now, false);
    // Dueño primero; si no es dueño de ningún club, el club donde lo invitaron como encargado.
    const membership = await this.ds
      .getRepository(ClubMember)
      .createQueryBuilder('m')
      .innerJoinAndSelect('m.club', 'c')
      .where('m.userId = :userId', { userId: user.id })
      .orderBy("m.role = 'owner'", 'DESC')
      .addOrderBy('m.createdAt', 'ASC')
      .getOne();
    return { name: user.name, clubName: membership?.club.name ?? null };
  }

  /**
   * Guarda la contraseña, gasta el link y cierra todas las sesiones abiertas del usuario.
   * Queda en la auditoría de cada club del que es dueño o encargado: quién, cuándo y desde dónde.
   */
  async use(token: string, password: string, from: { ip: string; userAgent: string }, now = new Date()): Promise<User> {
    // Primero una búsqueda barata: un link inventado no nos hace calcular bcrypt.
    await this.find(this.ds.manager, token, now, false);
    // El hash va antes de bloquear la fila: bcrypt tarda y no hace falta tener el lock mientras tanto.
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    return this.ds.transaction(async (em) => {
      const user = await this.find(em, token, now, true);
      const clubs = await em.findBy(ClubMember, { userId: user.id });
      for (const clubId of clubs.length ? clubs.map((m) => m.clubId) : [null]) {
        await audit(
          em,
          { userId: user.id, ip: from.ip },
          {
            action: 'password_link_used',
            clubId,
            detail: { userAgent: from.userAgent },
          },
        );
      }
      await em.update(
        User,
        { id: user.id },
        {
          passwordHash,
          passwordLinkHash: null,
          passwordLinkExpiresAt: null,
          sessionVersion: () => 'session_version + 1',
        },
      );
      await clearLoginFailures(em, user.email);
      return em.findOneByOrFail(User, { id: user.id });
    });
  }

  private async find(em: EntityManager, token: string, now: Date, lock: boolean): Promise<User> {
    if (!isLinkTokenShaped(token)) throw linkInvalid();
    const q = em
      .createQueryBuilder(User, 'u')
      // Las cuentas del equipo nunca: entran al admin con 2FA y una contraseña elegida por el link no lo tendría.
      .where(
        'u.passwordLinkHash = :hash AND u.passwordLinkExpiresAt > :now AND u.active = true AND u.platformRole IS NULL',
        { hash: hashLinkToken(token), now },
      );
    const user = await (lock ? q.setLock('pessimistic_write') : q).getOne();
    if (!user) throw linkInvalid();
    return user;
  }
}
