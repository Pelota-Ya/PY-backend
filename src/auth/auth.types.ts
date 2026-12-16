import type { Request } from 'express';
import type { ClubMember } from '@/clubs/club-member.entity';
import type { User } from '@/users/user.entity';

export const SESSION_COOKIE = 'py_session';
export const SESSION_HOURS = 12;

/** Sesión del equipo en pelota-ya-admin: otra cookie y otro destinatario (aud) que la del panel. No son intercambiables. */
export const ADMIN_SESSION_COOKIE = 'py_admin_session';
export const ADMIN_SESSION_HOURS = 8;
export const ADMIN_AUDIENCE = 'py-admin';

/** Pase entre la contraseña y el código del 2FA: 5 min, solo para /admin/auth/2fa/*. No abre ninguna ruta del admin. */
export const ADMIN_2FA_COOKIE = 'py_admin_2fa';
export const ADMIN_2FA_AUDIENCE = 'py-admin-2fa';
export const ADMIN_2FA_MINUTES = 5;

export interface SessionPayload {
  sub: string;
  /** Solo en sesiones del admin. */
  aud?: string;
  /** Versión de sesión (panel y admin): cambiar la contraseña o "Cerrar todas las sesiones" la sube y las viejas dejan de valer. */
  sv?: number;
  /** Id de esta sesión: cerrar sesión la anula solo a ella (RevokedSession). */
  jti?: string;
  /** Vencimiento, en segundos. Lo pone el JWT. */
  exp?: number;
}

export interface AuthedRequest extends Request {
  user?: User;
  clubMember?: ClubMember;
}
