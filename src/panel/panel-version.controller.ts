import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { CurrentMember } from '@/auth/decorators';
import type { ClubMember } from '@/clubs/club-member.entity';
import { ClubVersionService } from '@/clubs/club-version.service';

/**
 * Lo único que el panel pregunta cada 30 s. Si no cambió nada responde 304 sin cuerpo (el ETag lo pone Express), y
 * si cambió, el panel pide lo que tenga en pantalla.
 */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId/version')
export class PanelVersionController {
  constructor(private readonly versions: ClubVersionService) {}

  // `no-cache` y no `no-store`: el navegador tiene que guardarla para poder recibir el 304.
  @Get()
  @Header('Cache-Control', 'private, no-cache')
  async version(@CurrentMember() member: ClubMember) {
    return { version: await this.versions.of(member) };
  }
}
