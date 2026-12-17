import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { ClubsService } from '@/clubs/clubs.service';
import {
  CreateRecurringBookingDto,
  MoveDateDto,
  SkipDateDto,
  UpdateRecurringBookingDto,
} from '@/recurring-bookings/recurring-bookings.dto';
import { RecurringBookingsService } from '@/recurring-bookings/recurring-bookings.service';
import { RecurringDatesService } from '@/recurring-bookings/recurring-dates.service';
import { RecurringEditorService } from '@/recurring-bookings/recurring-editor.service';
import { RecurringOccurrenceMoverService } from '@/recurring-bookings/recurring-occurrence-mover.service';
import { RecurringPreviewService } from '@/recurring-bookings/recurring-preview.service';
import { CurrentUser } from '@/auth/decorators';
import { User } from '@/users/user.entity';

/** Turnos fijos del club. Los maneja cualquier encargado (dueño o staff): es operación diaria, como la agenda. */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId')
export class PanelRecurringController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly recurring: RecurringBookingsService,
    private readonly editor: RecurringEditorService,
    private readonly dates: RecurringDatesService,
    private readonly mover: RecurringOccurrenceMoverService,
    private readonly previews: RecurringPreviewService,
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
    @CurrentUser() user: User,
    @Body() dto: UpdateRecurringBookingDto,
  ) {
    return this.editor.update(await this.clubs.getById(clubId), user.id, recurringId, dto);
  }

  /** Cómo quedarían las próximas fechas con esa edición, y si se puede guardar. No guarda nada. */
  @Post('recurring-bookings/:recurringId/preview')
  async preview(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('recurringId', ParseUUIDPipe) recurringId: string,
    @Body() dto: UpdateRecurringBookingDto,
  ) {
    return this.previews.preview(await this.clubs.getById(clubId), recurringId, dto);
  }

  /** Cambia la hora, la duración o la cancha de una sola fecha. */
  @Post('recurring-bookings/:recurringId/dates/:date/move')
  async moveDate(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('recurringId', ParseUUIDPipe) recurringId: string,
    @Param('date') date: string,
    @CurrentUser() user: User,
    @Body() dto: MoveDateDto,
  ) {
    return this.mover.move(await this.clubs.getById(clubId), user.id, recurringId, date, dto);
  }

  @Post('recurring-bookings/:recurringId/end')
  async end(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('recurringId', ParseUUIDPipe) recurringId: string,
    @CurrentUser() user: User,
  ) {
    return this.recurring.end(await this.clubs.getById(clubId), user.id, recurringId);
  }

  @Post('recurring-bookings/:recurringId/skip')
  async skip(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('recurringId', ParseUUIDPipe) recurringId: string,
    @CurrentUser() user: User,
    @Body() dto: SkipDateDto,
  ) {
    return this.dates.skip(await this.clubs.getById(clubId), user.id, recurringId, dto.date);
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
