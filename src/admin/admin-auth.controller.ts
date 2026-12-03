import { Body, Controller, Get, HttpCode, Ip, Post, Res } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Response } from 'express';
import { DataSource } from 'typeorm';
import { LoginDto } from '@/auth/auth.controller';
import { AuthService, badCredentials } from '@/auth/auth.service';
import { ADMIN_AUDIENCE, ADMIN_SESSION_COOKIE, ADMIN_SESSION_HOURS } from '@/auth/auth.types';
import { CurrentUser, Public } from '@/auth/decorators';
import { AdminArea } from '@/auth/platform-role.guard';
import { sessionCookieOptions } from '@/auth/session-cookie';
import type { User } from '@/users/user.entity';
import { AdminAudit } from './admin-audit.entity';

const view = (u: User) => ({ id: u.id, name: u.name, email: u.email, platformRole: u.platformRole });

/** Login del equipo. Falta el segundo factor: es obligatorio antes de publicar el admin (PENDIENTES.md). */
@Controller('admin/auth')
export class AdminAuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly jwt: JwtService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Ip() ip: string, @Res({ passthrough: true }) res: Response) {
    const found = await this.auth.verifyCredentials(dto.email, dto.password);
    // Un dueño de club recibe el mismo error que un email inexistente.
    const user = found?.platformRole ? found : null;
    await this.ds.getRepository(AdminAudit).insert({
      actorUserId: user?.id ?? null,
      action: user ? 'login_ok' : 'login_failed',
      detail: { email: dto.email },
      ip,
    });
    if (!user) throw badCredentials();
    const token = await this.jwt.signAsync(
      { sub: user.id },
      { audience: ADMIN_AUDIENCE, expiresIn: `${ADMIN_SESSION_HOURS}h` },
    );
    res.cookie(ADMIN_SESSION_COOKIE, token, { ...sessionCookieOptions(), maxAge: ADMIN_SESSION_HOURS * 3600_000 });
    return view(user);
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(ADMIN_SESSION_COOKIE, sessionCookieOptions());
  }

  @AdminArea()
  @Get('me')
  me(@CurrentUser() user: User) {
    return view(user);
  }
}
