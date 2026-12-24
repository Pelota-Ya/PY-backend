import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { AdminArea, PlatformRoles } from '@/auth/platform-role.guard';
import { PlayerListDto } from './admin-players.dto';
import { AdminPlayersService } from './admin-players.service';

/** Personas que reservaron, sumando todos los clubes. Son datos personales: ventas no los ve. */
@AdminArea()
@PlatformRoles('superadmin', 'support')
@Controller('admin/players')
export class AdminPlayersController {
  constructor(private readonly players: AdminPlayersService) {}

  @Get()
  list(@Query() q: PlayerListDto) {
    return this.players.list(q);
  }

  /** `id`: el que viene en la lista (no el celular: es un dato personal). */
  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.players.detail(id);
  }
}
