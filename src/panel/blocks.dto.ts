import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateIf,
} from 'class-validator';
import { MAX_AFFECTED } from '@/bookings/core/block-range';
import { Trim } from '@/common/transforms';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Bloqueos en múltiplos de 15 minutos, como los manuales. */
const TIME = /^([01]\d|2[0-3]):(00|15|30|45)$/;

/** "Bloquear varios": canchas, rango de días y todo el día u horario. */
export class BlockRangeDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Elegí al menos una cancha.' })
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true, message: 'Cancha inválida.' })
  courtIds!: string[];

  @Matches(DATE, { message: 'La fecha tiene que tener el formato AAAA-MM-DD.' })
  fromDate!: string;

  @Matches(DATE, { message: 'La fecha tiene que tener el formato AAAA-MM-DD.' })
  toDate!: string;

  @IsBoolean()
  allDay!: boolean;

  @ValidateIf((o: BlockRangeDto) => !o.allDay)
  @Matches(TIME, { message: 'Elegí desde qué hora (en punto, y cuarto, y media o menos cuarto).' })
  startTime?: string;

  @ValidateIf((o: BlockRangeDto) => !o.allDay)
  @Matches(TIME, { message: 'Elegí hasta qué hora (en punto, y cuarto, y media o menos cuarto).' })
  endTime?: string;

  @IsString()
  @Trim()
  @Length(2, 80, { message: 'Contá el motivo del bloqueo.' })
  reason!: string;
}

/** Bloquear de verdad: con los turnos que el encargado vio en la vista previa y aceptó cancelar. */
export class CreateBlockRangeDto extends BlockRangeDto {
  @IsArray()
  @ArrayMaxSize(MAX_AFFECTED)
  @IsUUID('4', { each: true, message: 'Reserva inválida.' })
  confirmCancelIds!: string[];
}
