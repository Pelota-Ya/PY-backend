import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { PLAYER_SORTS, type PlayerSort } from './core/player-stats';

export class PlayerListDto {
  /** Nombre (sin tildes, cualquier parte) o celular (completo o parte de los dígitos). */
  @IsOptional()
  @IsString()
  @MaxLength(80, { message: 'La búsqueda puede tener hasta 80 letras.' })
  q?: string;

  /** Solo los turnos de ese club. */
  @IsOptional()
  @IsUUID('all', { message: 'Club inválido.' })
  clubId?: string;

  @IsOptional()
  @IsIn(PLAYER_SORTS, { message: 'Orden inválido.' })
  sort: PlayerSort = 'bookings';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page = 1;
}
