import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { ClubRoles } from '@/auth/decorators';
import { ReorderPhotosDto } from '@/club-images/club-images.dto';
import { ClubImagesService } from '@/club-images/club-images.service';
import { ImageUploadInterceptor } from '@/club-images/image-upload.interceptor';
import { ApiError } from '@/common/api-error';

/** Subidas por minuto por persona: alcanza para cargar todo de una vez, no para llenar el almacenamiento. */
const UPLOADS_PER_MINUTE = 20;

const fileOf = (file: Express.Multer.File | undefined) => {
  if (!file) throw new ApiError(HttpStatus.BAD_REQUEST, 'NO_FILE', 'Elegí una foto para subir.');
  return file.buffer;
};

/** Logo, banner y fotos del complejo. Verlas: cualquier encargado. Cambiarlas: solo el dueño. */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId/images')
export class PanelClubImagesController {
  constructor(private readonly images: ClubImagesService) {}

  @Get()
  view(@Param('clubId', ParseUUIDPipe) clubId: string) {
    return this.images.view(clubId);
  }

  @ClubRoles('owner')
  @Throttle({ default: { limit: UPLOADS_PER_MINUTE, ttl: 60_000 } })
  @UseInterceptors(ImageUploadInterceptor)
  @Put('logo')
  setLogo(@Param('clubId', ParseUUIDPipe) clubId: string, @UploadedFile() file?: Express.Multer.File) {
    return this.images.setSingle(clubId, 'logo', fileOf(file));
  }

  @ClubRoles('owner')
  @Delete('logo')
  removeLogo(@Param('clubId', ParseUUIDPipe) clubId: string) {
    return this.images.removeSingle(clubId, 'logo');
  }

  @ClubRoles('owner')
  @Throttle({ default: { limit: UPLOADS_PER_MINUTE, ttl: 60_000 } })
  @UseInterceptors(ImageUploadInterceptor)
  @Put('banner')
  setBanner(@Param('clubId', ParseUUIDPipe) clubId: string, @UploadedFile() file?: Express.Multer.File) {
    return this.images.setSingle(clubId, 'banner', fileOf(file));
  }

  @ClubRoles('owner')
  @Delete('banner')
  removeBanner(@Param('clubId', ParseUUIDPipe) clubId: string) {
    return this.images.removeSingle(clubId, 'banner');
  }

  @ClubRoles('owner')
  @Throttle({ default: { limit: UPLOADS_PER_MINUTE, ttl: 60_000 } })
  @UseInterceptors(ImageUploadInterceptor)
  @Post('photos')
  addPhoto(@Param('clubId', ParseUUIDPipe) clubId: string, @UploadedFile() file?: Express.Multer.File) {
    return this.images.addPhoto(clubId, fileOf(file));
  }

  /** Si algún día se suma un `PUT photos/:photoId`, declararlo después de este: si no, "order" se leería como un id. */
  @ClubRoles('owner')
  @Put('photos/order')
  reorder(@Param('clubId', ParseUUIDPipe) clubId: string, @Body() dto: ReorderPhotosDto) {
    return this.images.reorderPhotos(clubId, dto.ids);
  }

  @ClubRoles('owner')
  @Delete('photos/:photoId')
  removePhoto(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('photoId', ParseUUIDPipe) photoId: string) {
    return this.images.removePhoto(clubId, photoId);
  }
}
