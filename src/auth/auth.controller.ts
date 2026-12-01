import { Body, Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { env } from '@/config/env';
import { User } from '@/users/user.entity';
import { AuthService } from './auth.service';
import { SESSION_COOKIE, SESSION_HOURS } from './auth.types';
import { CurrentUser, Public } from './decorators';

class LoginDto {
  @IsEmail({}, { message: 'Ingresá un email válido.' })
  email!: string;

  @IsString()
  @MinLength(1, { message: 'Ingresá tu contraseña.' })
  @MaxLength(200)
  password!: string;
}

const cookieOptions = () => ({
  httpOnly: true,
  secure: env().NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
});

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const { token, user } = await this.auth.login(dto.email, dto.password);
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), maxAge: SESSION_HOURS * 3600_000 });
    return this.auth.me(user);
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(SESSION_COOKIE, cookieOptions());
  }

  @Get('me')
  me(@CurrentUser() user: User) {
    return this.auth.me(user);
  }
}
