import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { ClubRole } from '@/clubs/club-member.entity';
import type { AuthedRequest } from './auth.types';

export const IS_PUBLIC = 'isPublic';
/** Ruta sin login. Solo en src/public/** y en /auth/login. Nunca para "que ande". */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const IS_ADMIN_AREA = 'isAdminArea';

export const CLUB_ROLES = 'clubRoles';
/** Rol mínimo dentro del club. Sin este decorador, owner y staff pueden. */
export const ClubRoles = (...roles: ClubRole[]) => SetMetadata(CLUB_ROLES, roles);

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().user,
);

export const CurrentMember = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().clubMember,
);
