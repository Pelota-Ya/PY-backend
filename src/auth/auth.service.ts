import { randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { Repository } from 'typeorm';
import { ApiError } from '@/common/api-error';
import { ClubMember } from '@/clubs/club-member.entity';
import { User } from '@/users/user.entity';
import type { SessionPayload } from './auth.types';

export const BCRYPT_ROUNDS = 12;

// Hash de una contraseña aleatoria: si el email no existe se compara igual contra este, así la respuesta
// tarda lo mismo y no revela qué emails están registrados.
const DUMMY_HASH = bcrypt.hashSync(randomBytes(32).toString('hex'), BCRYPT_ROUNDS);

/** Mismo mensaje si no existe o si la contraseña está mal (no revelar qué emails existen). */
export const badCredentials = () =>
  new ApiError(HttpStatus.UNAUTHORIZED, 'BAD_CREDENTIALS', 'Email o contraseña incorrectos.');

@Injectable()
export class AuthService {
  constructor(
    private readonly jwt: JwtService,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(ClubMember) private readonly members: Repository<ClubMember>,
  ) {}

  /** El usuario activo con ese email y contraseña, o null. Tarda lo mismo si el email no existe. */
  async verifyCredentials(email: string, password: string): Promise<User | null> {
    const user = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('lower(u.email) = lower(:email) AND u.active = true', { email })
      .getOne();
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    // Sin contraseña (dueño que todavía no usó su link): no entra con nada.
    return user?.passwordHash && ok ? user : null;
  }

  async login(email: string, password: string): Promise<{ token: string; user: User }> {
    const user = await this.verifyCredentials(email, password);
    if (!user) throw badCredentials();
    return { token: await this.sessionToken(user), user };
  }

  /** Sesión del panel. Lleva la versión de sesión: al subirla, esta sesión deja de valer. */
  sessionToken(user: User): Promise<string> {
    const payload: SessionPayload = { sub: user.id, sv: user.sessionVersion };
    return this.jwt.signAsync(payload);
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
