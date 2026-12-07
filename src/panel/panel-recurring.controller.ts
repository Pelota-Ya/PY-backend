import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { ClubsService } from '@/clubs/clubs.service';
import {
  CreateRecurringBookingDto,
  SkipDateDto,
  UpdateRecurringBookingDto,
} from '@/recurring-bookings/recurring-bookings.dto';
import { RecurringBookingsService } from '@/recurring-bookings/recurring-bookings.service';
import { RecurringDatesService } from '@/recurring-bookings/recurring-dates.service';
import { RecurringEditorService } from '@/recurring-bookings/recurring-editor.service';

/** Turnos fijos del club. Los maneja cualquier encargado (dueño o staff): es operación diaria, como la agenda. */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId')
export class PanelRecurringController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly recurring: RecurringBookingsService,
    private readonly editor: RecurringEditorService,
    private readonly dates: RecurringDatesService,
  ) {}

  @Get('recurring-bookings')
  async list(@Param('clubId', ParseUUIDPipe) clubId: string) {
    return this.recurring.list(await this.clubs.getById(clubId));
  }

  @Post('recurring-bookings')
  async create(@Param('clubId', ParseUUIDPipe) clubId: string, @Body() dto: CreateRecurringBookingDto) {
    return this.recurring.create(await this.clubs.getById(clubId), dto);
  }

  @Patch('recurring-bookings/:recurringId')
  async update(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('recurringId', ParseUUIDPipe) recurringId: string,
    @Body() dto: UpdateRecurringBookingDto,
  ) {
    return this.editor.update(await this.clubs.getById(clubId), recurringId, dto);
  }

  @Post('recurring-bookings/:recurringId/end')
  async end(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('recurringId', ParseUUIDPipe) recurringId: string) {
    return this.recurring.end(await this.clubs.getById(clubId), recurringId);
  }

  @Post('recurring-bookings/:recurringId/skip')
  async skip(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('recurringId', ParseUUIDPipe) recurringId: string,
    @Body() dto: SkipDateDto,
  ) {
    return this.dates.skip(await this.clubs.getById(clubId), recurringId, dto.date);
  }

  /** Deshace "saltear": la fecha vuelve a quedar agendada si sigue libre. */
  @Post('recurring-bookings/:recurringId/unskip')
  async unskip(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('recurringId', ParseUUIDPipe) recurringId: string,
    @Body() dto: SkipDateDto,
  ) {
    return this.dates.unskip(await this.clubs.getById(clubId), recurringId, dto.date);
  }

  @Post('recurring-conflicts/:conflictId/resolve')
  async resolveConflict(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('conflictId', ParseUUIDPipe) conflictId: string,
  ) {
    return this.recurring.resolveConflict(await this.clubs.getById(clubId), conflictId);
  }
}
