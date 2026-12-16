import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Response } from 'express';
import { toString as qrSvg } from 'qrcode';
import { DataSource, type EntityManager, MoreThan } from 'typeorm';
import {
  ADMIN_2FA_AUDIENCE,
  ADMIN_2FA_COOKIE,
  ADMIN_2FA_MINUTES,
  ADMIN_AUDIENCE,
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_HOURS,
  type SessionPayload,
} from '@/auth/auth.types';
import { sessionCookieOptions, setSession } from '@/auth/session-cookie';
import { base32Encode, newSecret, otpauthUrl, verify } from '@/auth/totp/totp';
import { decryptSecret, encryptSecret, hashBackupCode, newBackupCodes } from '@/auth/totp/totp-crypto';
import { ApiError } from '@/common/api-error';
import { User } from '@/users/user.entity';
import { AdminAudit, type AuditAction } from './admin-audit.entity';

/** Códigos mal permitidos por persona en la ventana: después, 429 hasta que pase. */
export const MAX_FAILED_CODES = 10;
const FAILED_WINDOW_MS = 15 * 60_000;

const expired = () =>
  new ApiError(
    HttpStatus.UNAUTHORIZED,
    'TWO_FACTOR_EXPIRED',
    'Pasaron más de 5 minutos. Ingresá tu email y contraseña de nuevo.',
  );
const badCode = (kind: 'confirm' | 'totp' | 'backup') =>
  new ApiError(
    HttpStatus.UNAUTHORIZED,
    'BAD_CODE',
    kind === 'backup'
      ? 'Ese código de respaldo no es válido o ya lo usaste.'
      : 'El código no es válido. Escribí el que muestra la app ahora.',
  );

/**
 * Segundo paso del login del admin (TOTP). Entre la contraseña y el código, la persona solo tiene un pase de 5 min
 * (cookie aparte, otro `aud`) que no abre ninguna ruta del admin: la sesión se da recién con el código.
 */
@Injectable()
export class AdminTwoFactorService {
  constructor(
    private readonly jwt: JwtService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  private get users() {
    return this.ds.getRepository(User);
  }

  async log(userId: string | null, action: AuditAction, ip: string, detail: object = {}) {
    await this.ds
      .getRepository(AdminAudit)
      .insert({ actorUserId: userId, action, ip, clubId: null, detail: detail as never });
  }

  /** Después de la contraseña: el pase para el segundo paso. */
  async issuePending(res: Response, user: User) {
    // Con la versión de sesión: "Cerrar todas las sesiones" y el reset también matan un pase a medio usar.
    const token = await this.jwt.signAsync({ sub: user.id, sv: user.sessionVersion } satisfies SessionPayload, {
      audience: ADMIN_2FA_AUDIENCE,
      expiresIn: `${ADMIN_2FA_MINUTES}m`,
    });
    res.cookie(ADMIN_2FA_COOKIE, token, { ...pendingCookie(), maxAge: ADMIN_2FA_MINUTES * 60_000 });
  }

  /** La persona del pase, con su secreto. Sin pase válido: 401 para volver a la contraseña. */
  async pendingUser(token: unknown): Promise<User> {
    if (typeof token !== 'string') throw expired();
    let payload: SessionPayload;
    try {
      payload = await this.jwt.verifyAsync<SessionPayload>(token, { audience: ADMIN_2FA_AUDIENCE });
    } catch {
      throw expired();
    }
    const user = await this.users
      .createQueryBuilder('u')
      .addSelect(['u.totpSecret', 'u.totpLastStep'])
      .where('u.id = :id AND u.active = true AND u.platformRole IS NOT NULL', { id: payload.sub })
      .getOne();
    if (!user || user.sessionVersion !== payload.sv) throw expired();
    return user;
  }

  /** Primera vez: secreto nuevo (reemplaza uno a medio configurar) y el QR para la app. */
  async setup(user: User) {
    if (user.totpEnabledAt) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'TWO_FACTOR_ALREADY_ENABLED',
        'Ya configuraste la app: ingresá el código.',
      );
    }
    const secret = newSecret();
    await this.users.update({ id: user.id }, { totpSecret: encryptSecret(secret, user.id), totpLastStep: null });
    const url = otpauthUrl(secret, user.email);
    return { secret: base32Encode(secret), otpauthUrl: url, qrSvg: await qrSvg(url, { type: 'svg', margin: 1 }) };
  }

  /** Confirma la configuración con un código de la app: activa el 2FA y devuelve los códigos de respaldo. */
  async confirm(user: User, code: string, ip: string, now = new Date()): Promise<string[]> {
    if (user.totpEnabledAt) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'TWO_FACTOR_ALREADY_ENABLED',
        'Ya configuraste la app: ingresá el código.',
      );
    }
    if (!user.totpSecret) {
      throw new ApiError(HttpStatus.CONFLICT, 'TWO_FACTOR_SETUP_REQUIRED', 'Primero escaneá el código QR.');
    }
    const stored = user.totpSecret;
    const codes = newBackupCodes();
    await this.attempt(user, ip, now, 'confirm', async (em) => {
      const step = verify(decryptSecret(stored, user.id), code.trim(), now, null);
      if (step === null) return false;
      // Condicional: dos confirmaciones a la vez no generan dos juegos de códigos, y si mientras tanto otro "setup"
      // cambió el secreto, no se activa uno que la app no tiene.
      const r = await em
        .createQueryBuilder()
        .update(User)
        .set({ totpEnabledAt: now, totpLastStep: step, totpBackupCodes: codes.map(hashBackupCode) })
        .where('id = :id AND totp_enabled_at IS NULL AND totp_secret = :stored', { id: user.id, stored })
        .execute();
      return !!r.affected;
    });
    await this.log(user.id, 'two_factor_enabled', ip);
    return codes;
  }

  /** Login con el código de la app (6 dígitos) o con un código de respaldo (se gasta). */
  async verify(user: User, code: string, ip: string, now = new Date()): Promise<void> {
    if (!user.totpEnabledAt || !user.totpSecret) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'TWO_FACTOR_SETUP_REQUIRED',
        'Primero configurá la app de autenticación.',
      );
    }
    const secret = user.totpSecret;
    const clean = code.trim();
    if (/^\d{6}$/.test(clean)) {
      await this.attempt(user, ip, now, 'totp', async (em) => {
        const step = verify(decryptSecret(secret, user.id), clean, now, user.totpLastStep);
        if (step === null) return false;
        // Condicional: el mismo código mandado dos veces a la vez entra una sola.
        const r = await em
          .createQueryBuilder()
          .update(User)
          .set({ totpLastStep: step })
          .where('id = :id AND (totp_last_step IS NULL OR totp_last_step < :step)', { id: user.id, step })
          .execute();
        return !!r.affected;
      });
      return;
    }
    let left = 0;
    await this.attempt(user, ip, now, 'backup', async (em) => {
      const res: unknown = await em.query(
        `UPDATE users SET totp_backup_codes = array_remove(totp_backup_codes, $2)
         WHERE id = $1 AND $2 = ANY(totp_backup_codes)
         RETURNING cardinality(totp_backup_codes) AS left`,
        [user.id, hashBackupCode(clean)],
      );
      // El driver de pg devuelve [filas, cantidad] en UPDATE … RETURNING.
      const rows = (Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res) as { left: number }[];
      if (!rows.length) return false;
      left = rows[0].left;
      return true;
    });
    await this.log(user.id, 'backup_code_used', ip, { left });
  }

  /** Sesión del admin, con la versión actual: "Cerrar todas las sesiones" la invalida. */
  async issueSession(res: Response, user: User) {
    const { sessionVersion } = await this.users.findOneByOrFail({ id: user.id });
    const token = await this.jwt.signAsync({ sub: user.id, sv: sessionVersion } satisfies SessionPayload, {
      audience: ADMIN_AUDIENCE,
      jwtid: randomUUID(),
      expiresIn: `${ADMIN_SESSION_HOURS}h`,
    });
    res.clearCookie(ADMIN_2FA_COOKIE, pendingCookie());
    setSession(res, ADMIN_SESSION_COOKIE, token, ADMIN_SESSION_HOURS * 3600_000);
  }

  /** Cierra todas las sesiones de la persona en todos los dispositivos (incluida esta). */
  async revokeAll(user: User, ip: string) {
    await this.users.increment({ id: user.id }, 'sessionVersion', 1);
    await this.log(user.id, 'sessions_revoked', ip);
  }

  /**
   * Un intento de código, de a uno por persona (lock de Postgres): con muchos pedidos en paralelo desde varias IPs, el
   * tope de fallos igual se respeta. El fallo se guarda en la misma transacción, que se confirma (no se revierte).
   */
  private async attempt(
    user: User,
    ip: string,
    now: Date,
    kind: 'confirm' | 'totp' | 'backup',
    check: (em: EntityManager) => Promise<boolean>,
  ): Promise<void> {
    const ok = await this.ds.transaction(async (em) => {
      await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [user.id]);
      await this.checkLockout(em, user, now);
      if (await check(em)) return true;
      await em.insert(AdminAudit, {
        actorUserId: user.id,
        action: 'two_factor_failed',
        ip,
        clubId: null,
        detail: { kind },
      });
      return false;
    });
    if (!ok) throw badCode(kind);
  }

  private async checkLockout(em: EntityManager, user: User, now: Date) {
    const failed = await em.getRepository(AdminAudit).countBy({
      actorUserId: user.id,
      action: 'two_factor_failed',
      createdAt: MoreThan(new Date(now.getTime() - FAILED_WINDOW_MS)),
    });
    if (failed >= MAX_FAILED_CODES) {
      throw new ApiError(
        HttpStatus.TOO_MANY_REQUESTS,
        'TOO_MANY_ATTEMPTS',
        'Demasiados códigos incorrectos. Esperá 15 minutos y probá de nuevo.',
      );
    }
  }
}

/** El pase del segundo paso solo viaja a /admin/auth. */
export const pendingCookie = () => ({ ...sessionCookieOptions(), path: '/admin/auth' });
