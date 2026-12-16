import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import { User } from '@/users/user.entity';
import { AuthService } from './auth.service';
import { SESSION_COOKIE, SESSION_HOURS } from './auth.types';
import { CurrentUser, Public } from './decorators';
import { clearSession, setSession } from './session-cookie';

export class LoginDto {
  @IsEmail({}, { message: 'Ingresá un email válido.' })
  email!: string;

  @IsString()
  @MinLength(1, { message: 'Ingresá tu contraseña.' })
  @MaxLength(200)
  password!: string;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const { token, user } = await this.auth.login(dto.email, dto.password);
    setSession(res, SESSION_COOKIE, token, SESSION_HOURS * 3600_000);
    return this.auth.me(user);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.revokeSession(req.cookies?.[SESSION_COOKIE]);
    clearSession(res, SESSION_COOKIE);
  }

  @Get('me')
  me(@CurrentUser() user: User) {
    return this.auth.me(user);
  }
}
