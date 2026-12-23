import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { Repository } from 'typeorm';
import { AuthService, badCredentials, BCRYPT_ROUNDS, clearLoginFailures, DUMMY_HASH } from '@/auth/auth.service';
import type { SessionPayload } from '@/auth/auth.types';
import { RevokedSession } from '@/auth/revoked-session.entity';
import { ApiError, isPgError, PG } from '@/common/api-error';
import { PERSON_NAME, PERSON_NAME_MAX } from '@/common/person-name';
import { normalizeOrFail } from '@/customers/customers.service';
import type { GoogleIdentity } from './google-token.service';
import { Player } from './player.entity';
import type { RegisterPlayerDto, UpdatePlayerDto } from './player.dto';

export const PLAYER_SESSION_COOKIE = 'py_player_session';
/** El máximo que aceptan los navegadores para una cookie. Se renueva con cada visita, así no se cierra sola. */
export const PLAYER_SESSION_DAYS = 400;
/** Destinatario propio: una sesión de jugador no abre el panel ni el admin, y al revés tampoco. */
const PLAYER_AUDIENCE = 'py-player';

/** Los intentos fallidos del jugador se cuentan aparte de los del panel, aunque el email sea el mismo. */
const attemptKey = (email: string) => `player:${email}`;

@Injectable()
export class PlayerAuthService {
  constructor(
    private readonly auth: AuthService,
    private readonly jwt: JwtService,
    @InjectRepository(Player) private readonly players: Repository<Player>,
    @InjectRepository(RevokedSession) private readonly revoked: Repository<RevokedSession>,
  ) {}

  async register(dto: RegisterPlayerDto): Promise<Player> {
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    try {
      return await this.players.save(
        this.players.create({ name: dto.name, email: dto.email.toLowerCase(), passwordHash }),
      );
    } catch (e) {
      if (!isPgError(e, PG.UNIQUE_VIOLATION)) throw e;
      throw new ApiError(
        HttpStatus.CONFLICT,
        'EMAIL_TAKEN',
        'Ese email ya tiene cuenta. Entrá con tu contraseña o con Google.',
      );
    }
  }

  async login(rawEmail: string, password: string): Promise<Player> {
    const email = rawEmail.toLowerCase();
    await this.auth.countAttempt(attemptKey(email));
    const player = await this.players
      .createQueryBuilder('p')
      .addSelect('p.passwordHash')
      .where('p.email = :email', { email })
      .getOne();
    const ok = await bcrypt.compare(password, player?.passwordHash ?? DUMMY_HASH);
    if (!player?.passwordHash || !ok) throw badCredentials();
    await clearLoginFailures(this.players.manager, attemptKey(email));
    return player;
  }

  /**
   * Entra o crea la cuenta. Si el email ya tenía cuenta, pasa a ser de quien demostró con Google que es suyo: se borran
   * la contraseña, el celular y las sesiones que hubiera, y se sueltan sus turnos (siguen con su link), porque al
   * registrarse con email nadie verifica que sea propio.
   */
  async loginWithGoogle(google: GoogleIdentity): Promise<Player> {
    const known = await this.players.findOneBy({ googleSub: google.sub });
    if (known) return known;
    const name = google.name.trim().slice(0, PERSON_NAME_MAX).trim();
    // El WHERE evita que dos pedidos a la vez de la misma persona se cierren la sesión entre ellos.
    await this.players.query(
      `WITH claimed AS (
       INSERT INTO players (email, name, google_sub) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET google_sub = EXCLUDED.google_sub, name = EXCLUDED.name, password_hash = NULL,
         phone_e164 = NULL, session_version = players.session_version + 1, updated_at = now()
       WHERE players.google_sub IS DISTINCT FROM EXCLUDED.google_sub
       RETURNING id)
       UPDATE bookings SET player_id = NULL WHERE player_id IN (SELECT id FROM claimed)`,
      [google.email, PERSON_NAME.test(name) ? name : '', google.sub],
    );
    return this.players.findOneByOrFail({ googleSub: google.sub });
  }

  /** Devuelve null si la sesión se anuló mientras tanto (la cuenta pasó a su dueño con Google): no se guarda nada. */
  async update(player: Player, dto: UpdatePlayerDto): Promise<Player | null> {
    const changes = { name: dto.name, phoneE164: normalizeOrFail(dto.phone) };
    const { affected } = await this.players.update({ id: player.id, sessionVersion: player.sessionVersion }, changes);
    return affected ? { ...player, ...changes } : null;
  }

  /** Con `current` renueva esa misma sesión: conserva su id, así cerrar sesión anula también las copias anteriores. */
  sessionToken(player: Player, current?: string): Promise<string> {
    const jwtid = (current && this.jwt.decode<SessionPayload>(current).jti) || randomUUID();
    const payload: SessionPayload = { sub: player.id, sv: player.sessionVersion, aud: PLAYER_AUDIENCE };
    return this.jwt.signAsync(payload, { jwtid, expiresIn: `${PLAYER_SESSION_DAYS}d` });
  }

  /** El jugador de esta sesión, o null si no hay sesión válida. */
  async fromToken(token: unknown): Promise<Player | null> {
    if (typeof token !== 'string') return null;
    const payload = await this.jwt.verifyAsync<SessionPayload>(token, { audience: PLAYER_AUDIENCE }).catch(() => null);
    if (!payload?.jti || (await this.revoked.existsBy({ id: payload.jti }))) return null;
    const player = await this.players.findOneBy({ id: payload.sub });
    return player?.sessionVersion === payload.sv ? player : null;
  }
}
