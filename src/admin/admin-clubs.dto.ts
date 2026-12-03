import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { ClubLifecycle } from '@/clubs/club.entity';

const Trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
/** Campo opcional: vacío o solo espacios cuenta como "sin cargar". */
const TrimToUndefined = () =>
  Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : (value ?? undefined)));

export const LIFECYCLES: ClubLifecycle[] = ['lead', 'onboarding', 'pilot', 'active', 'suspended', 'churned'];
/** Rutas propias de la web pública: un club con ese link la taparía. */
const RESERVED_SLUGS = ['admin', 'api', 'ayuda', 'buscar', 'login', 'panel', 'privacidad', 'reserva', 'terminos'];

export class ClubDataDto {
  @Trim()
  @IsString()
  @Length(2, 80, { message: 'Ingresá el nombre del club.' })
  name!: string;

  @Trim()
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'El link solo lleva minúsculas, números y guiones.' })
  @Length(3, 60, { message: 'El link tiene que tener entre 3 y 60 letras.' })
  @Matches(new RegExp(`^(?!(${RESERVED_SLUGS.join('|')})$)`), { message: 'Ese link está reservado. Elegí otro.' })
  slug!: string;

  @Trim()
  @IsString()
  @Length(2, 120, { message: 'Ingresá la dirección.' })
  address!: string;

  @Trim()
  @IsString()
  @Length(2, 80, { message: 'Ingresá la localidad.' })
  city!: string;

  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsInt({ message: 'Las horas para cancelar van sin decimales.' })
  @Min(0)
  @Max(72, { message: 'Las horas para cancelar pueden ser hasta 72.' })
  cancellationHours!: number;

  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'Las notas pueden tener hasta 2000 letras.' })
  notes?: string;
}

export class OwnerDto {
  @Trim()
  @IsString()
  @Length(2, 80, { message: 'Ingresá el nombre del dueño.' })
  name!: string;

  @Trim()
  @IsEmail({}, { message: 'Ingresá un email válido.' })
  @MaxLength(200)
  email!: string;

  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  /** Obligatoria si el email no tiene usuario. Si ya existe, se conserva la que tenía. */
  @IsOptional()
  @IsString()
  @MaxLength(72, { message: 'La contraseña puede tener hasta 72 caracteres.' })
  password?: string;
}

export class CreateClubDto extends ClubDataDto {
  /** Lo genera el formulario. Si se corta la señal y se reintenta, no se crea dos veces. */
  @IsUUID('4')
  id!: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => OwnerDto)
  owner?: OwnerDto;
}

const REASON = { message: 'Contá el motivo del cambio.' };

export class UpdateClubDto extends ClubDataDto {
  @Trim()
  @IsString()
  @Length(3, 200, REASON)
  reason!: string;
}

export class LifecycleDto {
  @IsIn(LIFECYCLES, { message: 'Estado inválido.' })
  lifecycle!: ClubLifecycle;

  @Trim()
  @IsString()
  @Length(3, 200, REASON)
  reason!: string;
}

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
  @Min(0)
  @Max(100_000_000)
  price!: number;
}

export class CourtDto {
  @Trim()
  @IsString()
  @Length(1, 60, { message: 'Ingresá el nombre de la cancha.' })
  name!: string;

  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(100)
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

export class UpdateCourtDto extends CourtDto {
  @IsBoolean()
  active!: boolean;

  @Trim()
  @IsString()
  @Length(3, 200, REASON)
  reason!: string;
}

export class ClubListDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @IsOptional()
  @IsIn(LIFECYCLES)
  lifecycle?: ClubLifecycle;

  @IsOptional()
  @IsIn(['true'])
  atRisk?: 'true';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page = 1;
}
