import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { ClubRoles, CurrentUser } from '@/auth/decorators';
import { ClubStaffService } from '@/club-members/club-staff.service';
import type { User } from '@/users/user.entity';
import { InviteStaffDto, UpdateMemberDto } from './panel.dto';

/** Quién maneja el club: el dueño invita y quita encargados. Todo es solo del dueño. */
@UseGuards(ClubAccessGuard)
@ClubRoles('owner')
@Controller('clubs/:clubId/members')
export class PanelMembersController {
  constructor(private readonly staff: ClubStaffService) {}

  @Get()
  list(@Param('clubId', ParseUUIDPipe) clubId: string) {
    return this.staff.list(clubId);
  }

  // Cada invitación crea una cuenta: tope bajo por si un formulario se dispara de más.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post()
  invite(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Body() dto: InviteStaffDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    return this.staff.invite(clubId, dto, { userId: user.id, ip });
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':memberId/link')
  newLink(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    return this.staff.newLink(clubId, memberId, { userId: user.id, ip });
  }

  @Patch(':memberId')
  update(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() dto: UpdateMemberDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    return this.staff.setStatsAccess(clubId, memberId, dto.canSeeStats, { userId: user.id, ip });
  }

  @Delete(':memberId')
  @HttpCode(204)
  async remove(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ): Promise<void> {
    await this.staff.remove(clubId, memberId, { userId: user.id, ip });
  }
}
