import { Body, Controller, Get, Ip, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { CurrentUser } from '@/auth/decorators';
import { AdminArea, PlatformRoles } from '@/auth/platform-role.guard';
import { CreateCourtDto } from '@/courts/court.dto';
import type { User } from '@/users/user.entity';
import {
  ClubListDto,
  CreateClubDto,
  LifecycleDto,
  OwnerDto,
  PasswordLinkDto,
  UpdateClubDto,
  UpdateCourtDto,
} from './admin-clubs.dto';
import { AdminClubsQueries } from './admin-clubs.queries';
import { AdminClubsService } from './admin-clubs.service';

/** Backoffice del equipo. Todo el equipo lee; escribe solo un superadmin (sumar un dueño da acceso a los datos del club). */
@AdminArea()
@Controller('admin')
export class AdminClubsController {
  constructor(
    private readonly queries: AdminClubsQueries,
    private readonly clubs: AdminClubsService,
  ) {}

  @Get('stats/overview')
  overview() {
    return this.queries.overview();
  }

  @Get('system/checks')
  systemChecks() {
    return this.queries.systemChecks();
  }

  @Get('clubs')
  list(@Query() filters: ClubListDto) {
    return this.queries.list(filters);
  }

  @Get('clubs/:id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.queries.detail(id);
  }

  @PlatformRoles('superadmin')
  @Post('clubs')
  async create(@Body() dto: CreateClubDto, @CurrentUser() user: User, @Ip() ip: string) {
    return this.queries.detail(await this.clubs.create(dto, { userId: user.id, ip }));
  }

  @PlatformRoles('superadmin')
  @Put('clubs/:id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateClubDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.clubs.update(id, dto, { userId: user.id, ip });
    return this.queries.detail(id);
  }

  @PlatformRoles('superadmin')
  @Patch('clubs/:id/lifecycle')
  async lifecycle(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LifecycleDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.clubs.setLifecycle(id, dto.lifecycle, dto.reason, { userId: user.id, ip });
    return this.queries.detail(id);
  }

  @PlatformRoles('superadmin')
  @Post('clubs/:id/owners')
  async addOwner(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OwnerDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.clubs.addOwner(id, dto, { userId: user.id, ip });
    return this.queries.detail(id);
  }

  /** Todo el equipo: ventas lo usa en el alta y soporte cuando el dueño se olvida la contraseña. */
  @PlatformRoles('superadmin', 'support', 'sales')
  @Post('clubs/:id/owners/:userId/password-link')
  passwordLink(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: PasswordLinkDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    return this.clubs.createPasswordLink(id, userId, dto.reason, { userId: user.id, ip });
  }

  @PlatformRoles('superadmin')
  @Post('clubs/:id/courts')
  async addCourt(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCourtDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.clubs.addCourt(id, dto, { userId: user.id, ip });
    return this.queries.detail(id);
  }

  @PlatformRoles('superadmin')
  @Put('clubs/:id/courts/:courtId')
  async updateCourt(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('courtId', ParseUUIDPipe) courtId: string,
    @Body() dto: UpdateCourtDto,
    @CurrentUser() user: User,
    @Ip() ip: string,
  ) {
    await this.clubs.updateCourt(id, courtId, dto, { userId: user.id, ip });
    return this.queries.detail(id);
  }
}
