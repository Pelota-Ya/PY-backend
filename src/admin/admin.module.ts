import { CourtEditorService } from '@/courts/court-editor.service';
import { Module } from '@nestjs/common';
import { AdminAuthController } from './admin-auth.controller';
import { AdminClubsController } from './admin-clubs.controller';
import { AdminClubsQueries } from './admin-clubs.queries';
import { AdminClubsService } from './admin-clubs.service';
import { AdminTwoFactorService } from './admin-two-factor.service';

/** Rutas /admin/** para pelota-ya-admin. La sesión y los roles los resuelve AuthModule (global). */
@Module({
  controllers: [AdminAuthController, AdminClubsController],
  providers: [AdminClubsQueries, AdminClubsService, AdminTwoFactorService, CourtEditorService],
})
export class AdminModule {}
