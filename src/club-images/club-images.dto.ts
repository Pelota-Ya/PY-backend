import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';
import { MAX_PHOTOS } from './club-images.service';

export class ReorderPhotosDto {
  @IsArray({ message: 'Mandá la lista de fotos en el orden nuevo' })
  @ArrayMaxSize(MAX_PHOTOS, { message: `Un club tiene como máximo ${MAX_PHOTOS} fotos` })
  @IsUUID('4', { each: true, message: 'Una de las fotos no es válida' })
  ids!: string[];
}
