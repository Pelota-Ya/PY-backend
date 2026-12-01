import type { Request } from 'express';
import type { ClubMember } from '@/clubs/club-member.entity';
import type { User } from '@/users/user.entity';

export const SESSION_COOKIE = 'cy_session';
export const SESSION_HOURS = 12;

export interface SessionPayload {
  sub: string;
}

export interface AuthedRequest extends Request {
  user?: User;
  clubMember?: ClubMember;
}
