import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUUID } from 'class-validator';
import { ApiError, notFound } from '@/common/api-error';
import { ClubMember, type ClubRole } from '@/clubs/club-member.entity';
import type { AuthedRequest } from './auth.types';
import { CLUB_ROLES } from './decorators';

/** Cada cuánto se registra el uso del panel, para no escribir en la base en cada request. */
const ACTIVITY_EVERY_MS = 10 * 60_000;

/**
 * Para rutas /clubs/:clubId/**. Verifica que el usuario sea miembro del club y, si hay @ClubRoles, su rol.
 * Sin membresía → 404 (no revelar que el club existe).
 */
@Injectable()
export class ClubAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectRepository(ClubMember) private readonly members: Repository<ClubMember>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const clubId = req.params.clubId;
    if (!req.user || typeof clubId !== 'string' || !isUUID(clubId)) throw notFound();
    const member = await this.members.findOneBy({ clubId, userId: req.user.id });
    if (!member) throw notFound();
    const roles = this.reflector.getAllAndOverride<ClubRole[] | undefined>(CLUB_ROLES, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (roles?.length && !roles.includes(member.role)) {
      throw new ApiError(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'Esta acción es solo para el dueño del club.');
    }
    if (!member.lastActiveAt || Date.now() - member.lastActiveAt.getTime() > ACTIVITY_EVERY_MS) {
      await this.members.update({ id: member.id }, { lastActiveAt: new Date() });
    }
    req.clubMember = member;
    return true;
  }
}
