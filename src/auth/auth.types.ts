import type { Request } from 'express';
import type { ClubMember } from '@/clubs/club-member.entity';
import type { User } from '@/users/user.entity';

export const SESSION_COOKIE = 'cy_session';
export const SESSION_HOURS = 12;

/** Sesión del equipo en cancha-ya-admin: otra cookie y otro destinatario (aud) que la del panel. No son intercambiables. */
export const ADMIN_SESSION_COOKIE = 'cy_admin_session';
export const ADMIN_SESSION_HOURS = 8;
export const ADMIN_AUDIENCE = 'cy-admin';

export interface SessionPayload {
  sub: string;
  /** Solo en sesiones del admin. */
  aud?: string;
}

export interface AuthedRequest extends Request {
  user?: User;
  clubMember?: ClubMember;
}
