import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ApiError } from '@/common/api-error';
import { User } from '@/users/user.entity';
import {
  ADMIN_AUDIENCE,
  ADMIN_SESSION_COOKIE,
  type AuthedRequest,
  SESSION_COOKIE,
  type SessionPayload,
} from './auth.types';
import { IS_ADMIN_AREA, IS_PUBLIC } from './decorators';
import { RevokedSession } from './revoked-session.entity';

const unauthorized = () => new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', 'Iniciá sesión para continuar.');

/**
 * Guard global (default-deny): toda ruta exige sesión salvo @Public(). Relee el usuario en cada request.
 * Dos mundos que no se mezclan: las rutas @AdminArea() solo aceptan la sesión del equipo, y el resto solo la del panel.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(RevokedSession) private readonly revoked: Repository<RevokedSession>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const admin = !!this.reflector.getAllAndOverride<boolean>(IS_ADMIN_AREA, [ctx.getHandler(), ctx.getClass()]);
    const token: unknown = req.cookies?.[admin ? ADMIN_SESSION_COOKIE : SESSION_COOKIE];
    if (typeof token !== 'string') throw unauthorized();
    let payload: SessionPayload;
    try {
      payload = await this.jwt.verifyAsync<SessionPayload>(token);
    } catch {
      throw unauthorized();
    }
    if (payload.aud !== (admin ? ADMIN_AUDIENCE : undefined)) throw unauthorized();
    // Cerrada con "Cerrar sesión". Sin id no se podría anular: esas (anteriores a este control) tampoco valen.
    if (!payload.jti || (await this.revoked.existsBy({ id: payload.jti }))) throw unauthorized();
    const user = await this.users.findOneBy({ id: payload.sub, active: true });
    if (!user || (admin && !user.platformRole)) throw unauthorized();
    // Cambiar la contraseña o "Cerrar todas las sesiones" sube la versión: las sesiones emitidas antes dejan de valer.
    if (payload.sv !== user.sessionVersion) throw unauthorized();
    req.user = user;
    return true;
  }
}
