import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { CurrentUser } from '@/auth/decorators';
import { BlockRangeService } from '@/bookings/block-range.service';
import { PanelBookingViewsService } from '@/bookings/panel-booking-views.service';
import { ClubsService } from '@/clubs/clubs.service';
import type { User } from '@/users/user.entity';
import { BlockRangeDto, CreateBlockRangeDto } from './blocks.dto';

/**
 * "Bloquear varios" (lluvia, feriado, vacaciones). Dueño y staff: la lluvia la resuelve el que está en el club.
 * Siempre filtrado por el clubId de la ruta.
 */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId/blocks')
export class PanelBlocksController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly blocks: BlockRangeService,
    private readonly bookingViews: PanelBookingViewsService,
  ) {}

  /** Qué se bloquearía y qué turnos se cancelarían. No guarda nada. */
  @Post('preview')
  @HttpCode(200)
  async preview(@Param('clubId', ParseUUIDPipe) clubId: string, @Body() dto: BlockRangeDto) {
    const club = await this.clubs.getById(clubId);
    const p = await this.blocks.preview(club, dto);
    return { ...p, affected: await this.bookingViews.of(club, p.affected) };
  }

  @Post()
  async create(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @CurrentUser() user: User,
    @Body() dto: CreateBlockRangeDto,
  ) {
    const club = await this.clubs.getById(clubId);
    const { confirmCancelIds, ...input } = dto;
    const r = await this.blocks.create(club, user.id, input, confirmCancelIds);
    return { ...r, cancelled: await this.bookingViews.of(club, r.cancelled) };
  }

  @Get(':groupId')
  async group(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('groupId', ParseUUIDPipe) groupId: string) {
    return this.blocks.group(await this.clubs.getById(clubId), groupId);
  }

  @Post(':groupId/remove')
  @HttpCode(200)
  async remove(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @CurrentUser() user: User,
  ) {
    return this.blocks.removeGroup(await this.clubs.getById(clubId), user.id, groupId);
  }
}
