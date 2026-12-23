import { Module } from '@nestjs/common';
import { StorageService } from '@/storage/storage.service';
import { ClubImagesService } from './club-images.service';

/** Logo, banner y fotos del club. Los usan el panel (subir), la página pública y el admin (ver). */
@Module({
  providers: [StorageService, ClubImagesService],
  exports: [ClubImagesService],
})
export class ClubImagesModule {}
