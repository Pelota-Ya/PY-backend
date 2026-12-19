import { randomBytes, randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { type EntityManager, LessThan, Repository } from 'typeorm';
import { ApiError } from '@/common/api-error';
import { ClubMember } from '@/clubs/club-member.entity';
import { User } from '@/users/user.entity';
import type { SessionPayload } from './auth.types';
import { RevokedSession } from './revoked-session.entity';

export const BCRYPT_ROUNDS = 12;

/** Contraseñas mal permitidas por email en 15 min: después, 429 hasta que pase. */
export const MAX_FAILED_LOGINS = 10;

// Hash de una contraseña aleatoria: si el email no existe se compara igual contra este, así la respuesta
// tarda lo mismo y no revela qué emails están registrados.
export const DUMMY_HASH = bcrypt.hashSync(randomBytes(32).toString('hex'), BCRYPT_ROUNDS);

/** Mismo mensaje si no existe o si la contraseña está mal (no revelar qué emails existen). */
export const badCredentials = () =>
  new ApiError(HttpStatus.UNAUTHORIZED, 'BAD_CREDENTIALS', 'Email o contraseña incorrectos.');

export const clearLoginFailures = (em: EntityManager, email: string) =>
  em.query(`DELETE FROM login_failures WHERE email = lower($1)`, [email]);

@Injectable()
export class AuthService {
  constructor(
    private readonly jwt: JwtService,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(ClubMember) private readonly members: Repository<ClubMember>,
    @InjectRepository(RevokedSession) private readonly revoked: Repository<RevokedSession>,
  ) {}

  /**
   * El usuario activo con ese email y contraseña, o null. Tarda lo mismo si el email no existe.
   * Con demasiadas contraseñas mal para ese email, 429 sin mirar la contraseña.
   */
  async verifyCredentials(email: string, password: string): Promise<User | null> {
    await this.countAttempt(email);
    const user = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('lower(u.email) = lower(:email) AND u.active = true', { email })
      .getOne();
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    // Sin contraseña (dueño que todavía no usó su link): no entra con nada.
    if (!user?.passwordHash || !ok) return null;
    await clearLoginFailures(this.users.manager, email);
    return user;
  }

  /**
   * Anota el intento como fallido antes de mirar la contraseña (entrar bien borra la cuenta). Así, con muchos pedidos
   * en paralelo, el tope se respeta sin tener una transacción abierta mientras calcula bcrypt.
   */
  async countAttempt(email: string): Promise<void> {
    await this.users.manager.transaction(async (em) => {
      await em.query(`SELECT pg_advisory_xact_lock(hashtext('login:' || lower($1)))`, [email]);
      // Limpia los de todos. SKIP LOCKED: dos logins a la vez no se esperan ni se traban por los mismos vencidos.
      await em.query(
        `DELETE FROM login_failures WHERE id IN (
           SELECT id FROM login_failures WHERE created_at < now() - interval '15 minutes' FOR UPDATE SKIP LOCKED)`,
      );
      const [{ failed }] = await em.query<[{ failed: number }]>(
        `SELECT count(*)::int AS failed FROM login_failures
         WHERE email = lower($1) AND created_at >= now() - interval '15 minutes'`,
        [email],
      );
      if (failed >= MAX_FAILED_LOGINS) {
        throw new ApiError(
          HttpStatus.TOO_MANY_REQUESTS,
          'TOO_MANY_ATTEMPTS',
          'Demasiadas contraseñas incorrectas. Esperá 15 minutos y probá de nuevo.',
        );
      }
      await em.query(`INSERT INTO login_failures (email) VALUES (lower($1))`, [email]);
    });
  }

  async login(email: string, password: string): Promise<{ token: string; user: User }> {
    const user = await this.verifyCredentials(email, password);
    if (!user) throw badCredentials();
    return { token: await this.sessionToken(user), user };
  }

  /** Sesión del panel. Lleva la versión de sesión: al subirla, esta sesión deja de valer. */
  sessionToken(user: User): Promise<string> {
    const payload: SessionPayload = { sub: user.id, sv: user.sessionVersion };
    return this.jwt.signAsync(payload, { jwtid: randomUUID() });
  }

  /**
   * Anula esta sesión en el servidor: una copia del token deja de servir. Las otras siguen.
   * `keepDays`: para sesiones que se renuevan con el mismo id (jugador), donde otra copia puede vencer después que esta.
   */
  async revokeSession(token: unknown, keepDays?: number): Promise<void> {
    if (typeof token !== 'string') return;
    // Vencido o inventado: no hay nada que anular.
    const payload = await this.jwt.verifyAsync<SessionPayload>(token).catch(() => null);
    if (!payload?.jti || !payload.exp) return;
    const expiresAt = new Date(keepDays ? Date.now() + keepDays * 24 * 3600_000 : payload.exp * 1000);
    await this.revoked.upsert({ id: payload.jti, expiresAt }, ['id']);
    await this.revoked.delete({ expiresAt: LessThan(new Date()) });
  }

  async me(user: User) {
    const memberships = await this.members.find({ where: { userId: user.id }, relations: { club: true } });
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      clubs: memberships.map((m) => ({
        id: m.club.id,
        name: m.club.name,
        slug: m.club.slug,
        role: m.role,
        canSeeStats: m.role === 'owner' || m.canSeeStats,
      })),
    };
  }
}
