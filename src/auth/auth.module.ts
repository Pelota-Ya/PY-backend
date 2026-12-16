import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClubMember } from '@/clubs/club-member.entity';
import { env } from '@/config/env';
import { User } from '@/users/user.entity';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SESSION_HOURS } from './auth.types';
import { ClubAccessGuard } from './club-access.guard';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PasswordLinkController } from './password-link/password-link.controller';
import { PasswordLinkService } from './password-link/password-link.service';
import { RevokedSession } from './revoked-session.entity';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([User, ClubMember, RevokedSession]),
    JwtModule.registerAsync({
      useFactory: () => ({ secret: env().JWT_SECRET, signOptions: { expiresIn: `${SESSION_HOURS}h` } }),
    }),
  ],
  controllers: [AuthController, PasswordLinkController],
  providers: [AuthService, PasswordLinkService, ClubAccessGuard, { provide: APP_GUARD, useClass: JwtAuthGuard }],
  exports: [AuthService, PasswordLinkService, ClubAccessGuard, JwtModule, TypeOrmModule],
})
export class AuthModule {}
