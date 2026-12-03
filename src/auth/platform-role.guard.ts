import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiError } from '@/common/api-error';
import type { PlatformRole } from '@/users/user.entity';
import type { AuthedRequest } from './auth.types';
import { IS_ADMIN_AREA } from './decorators';

const PLATFORM_ROLES = 'platformRoles';
/** Roles del equipo que pueden usar la ruta. Sin este decorador, cualquiera del equipo. */
export const PlatformRoles = (...roles: PlatformRole[]) => SetMetadata(PLATFORM_ROLES, roles);

/** Corre después de JwtAuthGuard, que ya garantizó que es alguien del equipo. */
@Injectable()
export class PlatformRoleGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const role = ctx.switchToHttp().getRequest<AuthedRequest>().user?.platformRole;
    const roles = this.reflector.getAllAndOverride<PlatformRole[] | undefined>(PLATFORM_ROLES, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!role || (roles && !roles.includes(role))) {
      throw new ApiError(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'Tu usuario no tiene permiso para hacer esto.');
    }
    return true;
  }
}

/** Ruta del backoffice del equipo: usa la sesión del admin (cy_admin_session), nunca la del panel de un club. */
export const AdminArea = () => applyDecorators(SetMetadata(IS_ADMIN_AREA, true), UseGuards(PlatformRoleGuard));
