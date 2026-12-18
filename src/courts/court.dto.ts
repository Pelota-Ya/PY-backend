import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Trim, TrimToUndefined } from '@/common/transforms';

/** Cancha y sus horarios con precio, como los carga el admin o el dueño desde el panel. */
export class ScheduleBlockDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Elegí al menos un día en cada horario.' })
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  days!: number[];

  @IsInt()
  @Min(0)
  @Max(1439)
  startMinute!: number;

  @IsInt()
  @Min(1)
  @Max(1440)
  endMinute!: number;

  @IsInt({ message: 'El precio va en pesos, sin centavos.' })
  @Min(0, { message: 'El precio no puede ser negativo.' })
  @Max(100_000_000, { message: 'El precio puede ser hasta $100.000.000.' })
  price!: number;
}

export class CourtDto {
  @Trim()
  @IsString()
  @MinLength(1, { message: 'Ingresá el nombre de la cancha.' })
  @MaxLength(60, { message: 'El nombre de la cancha puede tener hasta 60 letras.' })
  name!: string;

  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'La descripción puede tener hasta 100 letras.' })
  description?: string;

  @IsIn(['futbol5', 'futbol7', 'futbol11', 'padel', 'tenis', 'voley', 'handball', 'basquet', 'otro'], {
    message: 'Elegí el deporte.',
  })
  sportCode!: string;

  @IsIn([30, 45, 60, 90, 120], { message: 'Elegí cuánto dura el turno.' })
  slotMinutes!: number;

  @IsArray()
  @ArrayMinSize(1, { message: 'Cargá al menos un horario.' })
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => ScheduleBlockDto)
  schedule!: ScheduleBlockDto[];
}

export class CreateCourtDto extends CourtDto {
  /** Lo genera el formulario. Si se corta la señal y se reintenta, no se crea dos veces. */
  @IsUUID('4')
  id!: string;
}

/** Edición desde el panel del club (solo el dueño). */
export class PanelUpdateCourtDto extends CourtDto {
  @IsBoolean()
  active!: boolean;

  /** El dueño ya vio el aviso de turnos que quedan fuera del horario nuevo y guarda igual. */
  @IsOptional()
  @IsBoolean()
  confirmOutside?: boolean;
}

/** Cómo empieza el contador: una cancha, varias o todas en un solo guardado. */
export class CourtsAutoStartDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Elegí al menos una cancha.' })
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  courtIds!: string[];

  @IsBoolean()
  autoStart!: boolean;
}
