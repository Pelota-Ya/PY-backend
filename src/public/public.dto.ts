import { IsBoolean, IsISO8601, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { Trim } from '@/common/transforms';
import { PERSON_NAME, PERSON_NAME_MESSAGE } from '../common/person-name';

export class AvailabilityQueryDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha tiene que tener el formato AAAA-MM-DD.' })
  date!: string;

  @IsOptional()
  @Matches(/^[a-z0-9]{2,20}$/, { message: 'Deporte inválido.' })
  sport?: string;
}

export class CreatePublicBookingDto {
  @IsUUID('4', { message: 'Cancha inválida.' })
  courtId!: string;

  /** Con offset o Z, ej. 2026-12-01T21:00:00-03:00. */
  @IsISO8601({ strict: true }, { message: 'Horario inválido.' })
  @Matches(/(Z|[+-]\d{2}:\d{2})$/, { message: 'El horario tiene que incluir la zona horaria.' })
  startsAt!: string;

  @IsString()
  @Trim()
  @Length(2, 60, { message: 'Ingresá tu nombre (entre 2 y 60 letras).' })
  @Matches(PERSON_NAME, { message: PERSON_NAME_MESSAGE })
  name!: string;

  @IsString()
  @MaxLength(30)
  phone!: string;

  /** Token del captcha invisible (Cloudflare Turnstile). Si falta, la API responde CAPTCHA_FAILED. */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  turnstileToken?: string;

  /** "Quiero este horario todas las semanas": el club lo aprueba (o no) desde el panel. */
  @IsOptional()
  @IsBoolean()
  wantsRecurring?: boolean;
}
