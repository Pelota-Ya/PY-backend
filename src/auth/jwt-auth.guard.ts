import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ApiError } from '@/common/api-error';
import { User } from '@/users/user.entity';
import { type AuthedRequest, SESSION_COOKIE, type SessionPayload } from './auth.types';
import { IS_PUBLIC } from './decorators';

const unauthorized = () => new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', 'Iniciá sesión para continuar.');

/** Guard global (default-deny): toda ruta exige sesión salvo @Public(). Relee el usuario en cada request. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token !== 'string') throw unauthorized();
    let payload: SessionPayload;
    try {
      payload = await this.jwt.verifyAsync<SessionPayload>(token);
    } catch {
      throw unauthorized();
    }
    const user = await this.users.findOneBy({ id: payload.sub, active: true });
    if (!user) throw unauthorized();
    req.user = user;
    return true;
  }
}
