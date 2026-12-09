import { Body, Controller, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { AuthService } from '../auth.service';
import { SESSION_COOKIE, SESSION_HOURS } from '../auth.types';
import { Public } from '../decorators';
import { setSession } from '../session-cookie';
import { PasswordLinkService } from './password-link.service';

export const MIN_PASSWORD = 8;
/** Adivinar un link es imposible (256 bits): el límite es para que nadie nos haga calcular bcrypt sin parar. */
export const PASSWORD_LINK_SAVES_PER_MINUTE = 10;

export class SetPasswordDto {
  @IsString()
  @MinLength(MIN_PASSWORD, { message: `La contraseña necesita al menos ${MIN_PASSWORD} caracteres.` })
  @MaxLength(200, { message: 'La contraseña puede tener hasta 200 caracteres.' })
  password!: string;
}

/** Pantalla del panel donde el dueño elige su contraseña con el link que le mandamos por WhatsApp. */
@Controller('auth/password-link')
export class PasswordLinkController {
  constructor(
    private readonly links: PasswordLinkService,
    private readonly auth: AuthService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':token')
  preview(@Param('token') token: string) {
    return this.links.preview(token);
  }

  @Public()
  @Throttle({ default: { limit: PASSWORD_LINK_SAVES_PER_MINUTE, ttl: 60_000 } })
  @Post(':token')
  @HttpCode(200)
  async use(@Param('token') token: string, @Body() dto: SetPasswordDto, @Res({ passthrough: true }) res: Response) {
    const user = await this.links.use(token, dto.password);
    setSession(res, SESSION_COOKIE, await this.auth.sessionToken(user), SESSION_HOURS * 3600_000);
    return this.auth.me(user);
  }
}
