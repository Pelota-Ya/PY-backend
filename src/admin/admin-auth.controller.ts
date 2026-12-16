import { Body, Controller, Get, Header, HttpCode, Ip, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import { LoginDto } from '@/auth/auth.controller';
import { AuthService, badCredentials } from '@/auth/auth.service';
import { ADMIN_2FA_COOKIE, ADMIN_SESSION_COOKIE } from '@/auth/auth.types';
import { CurrentUser, Public } from '@/auth/decorators';
import { AdminArea } from '@/auth/platform-role.guard';
import { clearSession } from '@/auth/session-cookie';
import type { User } from '@/users/user.entity';
import { AdminTwoFactorService, pendingCookie } from './admin-two-factor.service';

/** Lo que devuelven estas rutas (la clave del QR, los códigos de respaldo) no se guarda en ningún caché. */
const NO_STORE = ['Cache-Control', 'no-store'] as const;

const view = (u: User) => ({ id: u.id, name: u.name, email: u.email, platformRole: u.platformRole });

export class TwoFactorCodeDto {
  /** 6 dígitos de la app o un código de respaldo ("abcd-efgh"). */
  @IsString({ message: 'Escribí el código.' })
  @MinLength(6, { message: 'Escribí el código.' })
  @MaxLength(20, { message: 'El código es demasiado largo.' })
  code!: string;
}

/**
 * Login del equipo en dos pasos: contraseña → código de la app (TOTP). Sin el código no hay sesión. La primera vez,
 * el segundo paso es configurar la app (QR) y recibir los códigos de respaldo.
 */
@Controller('admin/auth')
export class AdminAuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly twoFactor: AdminTwoFactorService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  @Header(...NO_STORE)
  async login(@Body() dto: LoginDto, @Ip() ip: string, @Res({ passthrough: true }) res: Response) {
    const found = await this.auth.verifyCredentials(dto.email, dto.password);
    // Un dueño de club recibe el mismo error que un email inexistente.
    const user = found?.platformRole ? found : null;
    await this.twoFactor.log(user?.id ?? null, user ? 'password_ok' : 'login_failed', ip, { email: dto.email });
    if (!user) throw badCredentials();
    await this.twoFactor.issuePending(res, user);
    return { next: user.totpEnabledAt ? 'totp' : 'setup' } as const;
  }

  /** Primera vez: el QR (y la clave para escribirla a mano) para configurar la app. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('2fa/setup')
  @HttpCode(200)
  @Header(...NO_STORE)
  async setup(@Req() req: Request) {
    return this.twoFactor.setup(await this.twoFactor.pendingUser(req.cookies?.[ADMIN_2FA_COOKIE]));
  }

  /** Confirma la app con un código: activa el 2FA, da la sesión y los códigos de respaldo (se ven una sola vez). */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('2fa/confirm')
  @HttpCode(200)
  @Header(...NO_STORE)
  async confirm(
    @Body() dto: TwoFactorCodeDto,
    @Req() req: Request,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const user = await this.twoFactor.pendingUser(req.cookies?.[ADMIN_2FA_COOKIE]);
    const backupCodes = await this.twoFactor.confirm(user, dto.code, ip);
    await this.twoFactor.issueSession(res, user);
    await this.twoFactor.log(user.id, 'login_ok', ip);
    return { user: view(user), backupCodes };
  }

  /** Segundo paso de siempre: el código de la app o uno de respaldo. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('2fa/verify')
  @HttpCode(200)
  @Header(...NO_STORE)
  async verify(
    @Body() dto: TwoFactorCodeDto,
    @Req() req: Request,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const user = await this.twoFactor.pendingUser(req.cookies?.[ADMIN_2FA_COOKIE]);
    await this.twoFactor.verify(user, dto.code, ip);
    await this.twoFactor.issueSession(res, user);
    await this.twoFactor.log(user.id, 'login_ok', ip);
    return view(user);
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.revokeSession(req.cookies?.[ADMIN_SESSION_COOKIE]);
    clearSession(res, ADMIN_SESSION_COOKIE);
    res.clearCookie(ADMIN_2FA_COOKIE, pendingCookie());
  }

  /** Cierra todas las sesiones de la persona, en todos los dispositivos (incluida esta). */
  @AdminArea()
  @Post('sessions/revoke')
  @HttpCode(204)
  async revokeAll(@CurrentUser() user: User, @Ip() ip: string, @Res({ passthrough: true }) res: Response) {
    await this.twoFactor.revokeAll(user, ip);
    clearSession(res, ADMIN_SESSION_COOKIE);
  }

  @AdminArea()
  @Get('me')
  @Header(...NO_STORE)
  me(@CurrentUser() user: User) {
    return view(user);
  }
}
