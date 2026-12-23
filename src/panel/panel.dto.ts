import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  MinLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { Trim } from '@/common/transforms';
import { STATS_PERIODS, type StatsPeriod } from '@/stats/core/periods';
import { PERSON_NAME, PERSON_NAME_MAX, PERSON_NAME_MESSAGE, PERSON_NAME_TOO_LONG } from '../common/person-name';

export class AgendaQueryDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha tiene que tener el formato AAAA-MM-DD.' })
  date!: string;
}

export class StatsQueryDto {
  @IsOptional()
  @IsIn(STATS_PERIODS, { message: 'Período inválido.' })
  period?: StatsPeriod;

  @IsOptional()
  @Matches(/^[a-z0-9]{2,20}$/, { message: 'Deporte inválido.' })
  sport?: string;
}

export class AgendaMonthQueryDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'El mes tiene que tener el formato AAAA-MM.' })
  month!: string;
}

const tz = /(Z|[+-]\d{2}:\d{2})$/;

/** "Empezó": sin hora = ahora. Con hora, corrige cuándo empezaron ("hace 10 min", "a la hora"). */
export class StartBookingDto {
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(tz, { message: 'El horario tiene que incluir la zona horaria.' })
  startedAt?: string;
}

/** Cambiar día, hora, duración o cancha de un turno sin cancelarlo. */
export class MoveBookingDto {
  @IsUUID('4', { message: 'Cancha inválida.' })
  courtId!: string;

  @IsISO8601({ strict: true })
  @Matches(tz, { message: 'El horario tiene que incluir la zona horaria.' })
  startsAt!: string;

  @IsISO8601({ strict: true })
  @Matches(tz, { message: 'El horario tiene que incluir la zona horaria.' })
  endsAt!: string;
}

export class CreateManualBookingDto {
  @IsIn(['booking', 'block'])
  kind!: 'booking' | 'block';

  @IsUUID('4', { message: 'Cancha inválida.' })
  courtId!: string;

  @IsISO8601({ strict: true })
  @Matches(tz, { message: 'El horario tiene que incluir la zona horaria.' })
  startsAt!: string;

  @IsISO8601({ strict: true })
  @Matches(tz, { message: 'El horario tiene que incluir la zona horaria.' })
  endsAt!: string;

  @ValidateIf((o: CreateManualBookingDto) => o.kind === 'booking')
  @IsString()
  @Trim()
  @MinLength(2, { message: 'Ingresá el nombre del cliente.' })
  @MaxLength(PERSON_NAME_MAX, { message: PERSON_NAME_TOO_LONG })
  @Matches(PERSON_NAME, { message: PERSON_NAME_MESSAGE })
  customerName?: string;

  @ValidateIf((o: CreateManualBookingDto) => o.kind === 'booking')
  @IsString()
  @MaxLength(30)
  customerPhone?: string;

  @IsOptional()
  @IsInt({ message: 'El precio tiene que ser un número entero.' })
  @Min(0)
  @Max(100_000_000, { message: 'El precio puede ser de hasta $100.000.000.' })
  price?: number;

  @ValidateIf((o: CreateManualBookingDto) => o.kind === 'block')
  @IsString()
  @Length(2, 80, { message: 'Contá el motivo del bloqueo.' })
  blockReason?: string;

  /** Una por hoja de "Nuevo turno": si el pedido llega dos veces, se devuelve la reserva que ya se creó. */
  @IsOptional()
  @IsUUID('4', { message: 'Clave del pedido inválida.' })
  idempotencyKey?: string;
}

export class CancelBatchDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Elegí al menos una reserva.' })
  @ArrayMaxSize(50, { message: 'Se pueden cancelar hasta 50 reservas por vez.' })
  @IsUUID('4', { each: true, message: 'Reserva inválida.' })
  bookingIds!: string[];
}

export class TrustActionDto {
  @IsIn(['trust', 'block', 'untrust', 'reset'], { message: 'Acción inválida.' })
  action!: 'trust' | 'block' | 'untrust' | 'reset';
}

export class WebBookingSettingsDto {
  @IsInt()
  @Min(1, { message: 'El tope para números nuevos tiene que ser al menos 1.' })
  @Max(20, { message: 'El tope para números nuevos puede ser hasta 20.' })
  maxActiveNew!: number;

  @IsInt()
  @Min(1, { message: 'El tope para clientes conocidos tiene que ser al menos 1.' })
  @Max(50, { message: 'El tope para clientes conocidos puede ser hasta 50.' })
  maxActiveKnown!: number;

  @IsBoolean()
  requireApprovalForNew!: boolean;

  /** Opcional: un panel que todavía no lo conoce no lo manda y queda como está. */
  @IsOptional()
  @IsBoolean()
  playersChooseCourt?: boolean;

  @IsInt()
  @Min(2, { message: 'La alerta necesita al menos 2 reservas.' })
  @Max(50)
  burstThreshold!: number;

  @IsInt()
  @Min(5, { message: 'La ventana de la alerta es de 5 a 240 minutos.' })
  @Max(240, { message: 'La ventana de la alerta es de 5 a 240 minutos.' })
  burstWindowMinutes!: number;
}

/** El dueño invita a un encargado. */
export class UpdateMemberDto {
  @IsBoolean()
  canSeeStats!: boolean;
}

export class InviteStaffDto {
  @IsString()
  @Trim()
  @Length(2, 80, { message: 'Ingresá el nombre del encargado (entre 2 y 80 letras).' })
  @Matches(PERSON_NAME, { message: PERSON_NAME_MESSAGE })
  name!: string;

  @IsString()
  @Trim()
  @IsEmail({}, { message: 'Ingresá un email válido.' })
  @MaxLength(200, { message: 'El email puede tener hasta 200 letras.' })
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;
}

export class CustomersQueryDto {
  /** Nombre (sin tildes, cualquier parte) o celular (completo o parte de los dígitos). */
  @IsOptional()
  @IsString()
  @MaxLength(80, { message: 'La búsqueda puede tener hasta 80 letras.' })
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  offset = 0;
}
