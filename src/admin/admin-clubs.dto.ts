import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsByteLength,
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
  MinLength,
  ValidateNested,
} from 'class-validator';
import type { ClubLifecycle } from '@/clubs/club.entity';
import { PROVINCE_CODES, type ProvinceCode } from '@/clubs/provinces';
import { Trim, TrimToUndefined } from '@/common/transforms';
import { CourtDto } from '@/courts/court.dto';
import { PERSON_NAME, PERSON_NAME_MESSAGE } from '../common/person-name';

export const LIFECYCLES: ClubLifecycle[] = ['lead', 'onboarding', 'pilot', 'active', 'suspended', 'churned'];
/** Rutas propias de la web pública: un club con ese link la taparía. */
const RESERVED_SLUGS = [
  'admin',
  'api',
  'ayuda',
  'buscar',
  'cuenta',
  'login',
  'mis-turnos',
  'panel',
  'privacidad',
  'reserva',
  'terminos',
];

export class ClubDataDto {
  @Trim()
  @IsString()
  @MinLength(2, { message: 'Ingresá el nombre del club.' })
  @MaxLength(80, { message: 'El nombre del club puede tener hasta 80 letras.' })
  name!: string;

  @Trim()
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'El link solo lleva minúsculas, números y guiones.' })
  @Length(3, 60, { message: 'El link tiene que tener entre 3 y 60 letras.' })
  @Matches(new RegExp(`^(?!(${RESERVED_SLUGS.join('|')})$)`), { message: 'Ese link está reservado. Elegí otro.' })
  slug!: string;

  @Trim()
  @IsString()
  @MinLength(2, { message: 'Ingresá la dirección.' })
  @MaxLength(120, { message: 'La dirección puede tener hasta 120 letras.' })
  address!: string;

  @Trim()
  @IsString()
  @MinLength(2, { message: 'Ingresá la localidad.' })
  @MaxLength(80, { message: 'La localidad puede tener hasta 80 letras.' })
  city!: string;

  /** Opcional para no romper un admin sin actualizar: si no viene, se conserva la que tenía. */
  @IsOptional()
  @IsIn(PROVINCE_CODES, { message: 'Elegí una provincia de la lista.' })
  province?: ProvinceCode;

  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(30, { message: 'El teléfono puede tener hasta 30 caracteres.' })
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
  @MinLength(2, { message: 'Ingresá el nombre del dueño.' })
  @MaxLength(80, { message: 'El nombre del dueño puede tener hasta 80 letras.' })
  @Matches(PERSON_NAME, { message: PERSON_NAME_MESSAGE })
  name!: string;

  @Trim()
  @IsEmail({}, { message: 'Ingresá un email válido.' })
  @MaxLength(200, { message: 'El email puede tener hasta 200 letras.' })
  email!: string;

  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(30, { message: 'El teléfono puede tener hasta 30 caracteres.' })
  phone?: string;

  /** Opcional: sin ella el dueño no entra hasta elegirla con el link. Si el email ya tiene usuario, se conserva la suya. */
  @IsOptional()
  @IsString()
  @IsByteLength(0, 72, {
    message: 'La contraseña es demasiado larga: usá hasta 72 letras (menos si tiene tildes o ñ).',
  })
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
const REASON_MAX = { message: 'El motivo puede tener hasta 200 letras.' };

export class UpdateClubDto extends ClubDataDto {
  @Trim()
  @IsString()
  @MinLength(3, REASON)
  @MaxLength(200, REASON_MAX)
  reason!: string;
}

export class LifecycleDto {
  @IsIn(LIFECYCLES, { message: 'Estado inválido.' })
  lifecycle!: ClubLifecycle;

  @Trim()
  @IsString()
  @MinLength(3, REASON)
  @MaxLength(200, REASON_MAX)
  reason!: string;
}

/** Generar el link de contraseña equivale a resetearla: va con motivo, que queda en la auditoría. */
export class PasswordLinkDto {
  @Trim()
  @IsString()
  @MinLength(3, REASON)
  @MaxLength(200, REASON_MAX)
  reason!: string;
}

export class UpdateCourtDto extends CourtDto {
  @IsBoolean()
  active!: boolean;

  @Trim()
  @IsString()
  @MinLength(3, REASON)
  @MaxLength(200, REASON_MAX)
  reason!: string;
}

export class ClubListDto {
  @IsOptional()
  @IsString()
  @MaxLength(80, { message: 'La búsqueda puede tener hasta 80 letras.' })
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
