import { Body, Controller, Delete, Get, Ip, Param, ParseUUIDPipe, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { ClubRoles, CurrentUser } from '@/auth/decorators';
import { notFound } from '@/common/api-error';
import { CourtDeletionService } from '@/courts/court-deletion.service';
import { CourtEditorService } from '@/courts/court-editor.service';
import { CourtsAutoStartDto, CreateCourtDto, PanelUpdateCourtDto } from '@/courts/court.dto';
import { Court } from '@/courts/court.entity';
import type { User } from '@/users/user.entity';

/** Canchas del club. Verlas: cualquier encargado. Crearlas, editarlas y borrarlas: solo el dueño. */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId/courts')
export class PanelCourtsController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly editor: CourtEditorService,
    private readonly deletion: CourtDeletionService,
  ) {}

  @Get()
  async list(@Param('clubId', ParseUUIDPipe) clubId: string) {
    const courts = await this.ds.getRepository(Court).find({
      where: { clubId },
      relations: { priceRules: true },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
    return courts.map(panelCourtView);
  }

  @ClubRoles('owner')
  @Post()
  async create(@Param('clubId', ParseUUIDPipe) clubId: string, @Body() dto: CreateCourtDto) {
    await this.ds.transaction((em) => this.editor.create(em, clubId, dto));
    return this.one(clubId, dto.id);
  }

  /** Cómo empieza el contador de los turnos. Todas o ninguna: si una cancha no es del club, no cambia nada. */
  @ClubRoles('owner')
  @Patch('auto-start')
  async setAutoStart(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Body() { courtIds, autoStart }: CourtsAutoStartDto,
  ) {
    await this.ds.transaction(async (em) => {
      const r = await em.getRepository(Court).update({ id: In(courtIds), clubId }, { autoStart });
      if (r.affected !== courtIds.length) throw notFound('No encontramos esa cancha. Actualizá la página.');
    });
    return this.list(clubId);
  }

  @ClubRoles('owner')
  @Put(':courtId')
  async update(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('courtId', ParseUUIDPipe) courtId: string,
    @Body() { active, confirmOutside, ...dto }: PanelUpdateCourtDto,
  ) {
    await this.ds.transaction((em) =>
      this.editor.update(em, clubId, courtId, dto, { active, confirmOutside: confirmOutside ?? false }),
    );
    return this.one(clubId, courtId);
  }

  /** Qué se pierde si se borra: se muestra antes de confirmar. */
  @ClubRoles('owner')
  @Get(':courtId/deletion')
  deletionPreview(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('courtId', ParseUUIDPipe) courtId: string) {
    return this.deletion.preview(clubId, courtId);
  }

  /** Borra la cancha y todo lo suyo. Devuelve los turnos por jugar que se cancelaron, para avisar a cada jugador. */
  @ClubRoles('owner')
  @Delete(':courtId')
  remove(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Param('courtId', ParseUUIDPipe) courtId: string,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    return this.deletion.delete(clubId, { userId: user.id, ip }, courtId);
  }

  private async one(clubId: string, id: string) {
    const court = await this.ds
      .getRepository(Court)
      .findOneOrFail({ where: { id, clubId }, relations: { priceRules: true } });
    return panelCourtView(court);
  }
}

function panelCourtView(c: Court) {
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    sportCode: c.sportCode,
    slotMinutes: c.slotMinutes,
    active: c.active,
    autoStart: c.autoStart,
    priceRules: c.priceRules
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startMinute - b.startMinute)
      .map((r) => ({
        id: r.id,
        dayOfWeek: r.dayOfWeek,
        startMinute: r.startMinute,
        endMinute: r.endMinute,
        price: r.price,
      })),
  };
}
