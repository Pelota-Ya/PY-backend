import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { CurrentMember } from '@/auth/decorators';
import type { ClubMember } from '@/clubs/club-member.entity';
import { NotificationsService } from '@/notifications/notifications.service';
import { DismissNotificationDto, NotificationsUntilDto } from './notifications.dto';

/** Campana del panel. Cada persona tiene la suya: el club y la persona salen de la membresía que verificó el guard. */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId/notifications')
export class PanelNotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentMember() member: ClubMember) {
    return this.notifications.list(member);
  }

  @Post('seen')
  @HttpCode(204)
  async seen(@CurrentMember() member: ClubMember, @Body() dto: NotificationsUntilDto) {
    await this.notifications.markSeen(member, dto.until);
  }

  @Post('dismiss')
  @HttpCode(204)
  async dismiss(@CurrentMember() member: ClubMember, @Body() dto: DismissNotificationDto) {
    await this.notifications.dismiss(member, dto.key);
  }

  @Post('clear')
  @HttpCode(204)
  async clear(@CurrentMember() member: ClubMember, @Body() dto: NotificationsUntilDto) {
    await this.notifications.clear(member, dto.until);
  }
}
