import { Controller, Get, HttpStatus, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { CurrentMember } from '@/auth/decorators';
import { ApiError } from '@/common/api-error';
import type { ClubMember } from '@/clubs/club-member.entity';
import { ClubsService } from '@/clubs/clubs.service';
import { ClubStatsService } from '@/stats/club-stats.service';
import { StatsQueryDto } from './panel.dto';

/** Resumen y métricas del club. El dueño siempre; un encargado, si el dueño le dio acceso (canSeeStats). */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId/stats')
export class PanelStatsController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly stats: ClubStatsService,
  ) {}

  @Get()
  async get(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Query() q: StatsQueryDto,
    @CurrentMember() member: ClubMember,
  ) {
    if (member.role !== 'owner' && !member.canSeeStats) {
      throw new ApiError(HttpStatus.FORBIDDEN, 'STATS_FORBIDDEN', 'El dueño del club no te dio acceso al resumen.');
    }
    return this.stats.stats(await this.clubs.getById(clubId), q.period ?? 'last_4_weeks', q.sport);
  }
}
