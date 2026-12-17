import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  MinLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Trim, TrimToNull, TrimToUndefined } from '@/common/transforms';
import { PERSON_NAME, PERSON_NAME_MAX, PERSON_NAME_MESSAGE, PERSON_NAME_TOO_LONG } from '../common/person-name';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = 'La fecha tiene que tener el formato AAAA-MM-DD.';
const WEEKS_MESSAGE = 'Elegí al menos una semana del mes.';

export class CreateRecurringBookingDto {
  /** Lo genera el cliente: si el alta se reintenta (doble toque, se cortó la red), no se duplica. */
  @IsUUID('4', { message: 'Turno fijo inválido.' })
  id!: string;

  @IsUUID('4', { message: 'Cancha inválida.' })
  courtId!: string;

  @IsInt({ message: 'Elegí un día de la semana.' })
  @Min(0, { message: 'Elegí un día de la semana.' })
  @Max(6, { message: 'Elegí un día de la semana.' })
  dayOfWeek!: number;

  /** Minutos desde las 00:00 en la hora del club (21:00 = 1260). */
  @IsInt({ message: 'Elegí la hora.' })
  @Min(0, { message: 'Elegí la hora.' })
  @Max(1439, { message: 'Elegí la hora.' })
  startMinute!: number;

  /** Sin cargar: la duración del turno de la cancha. */
  @IsOptional()
  @IsInt({ message: 'La duración tiene que ser un número entero de minutos.' })
  @Min(15, { message: 'La duración mínima es de 15 minutos.' })
  @Max(300, { message: 'La duración máxima es de 5 horas.' })
  durationMinutes?: number;

  /** Qué vez de ese día en el mes le toca (1 a 5): [1, 2] = el 1º y el 2º lunes. Sin cargar: todas las semanas. */
  @IsOptional()
  @IsArray({ message: WEEKS_MESSAGE })
  @ArrayNotEmpty({ message: WEEKS_MESSAGE })
  @ArrayMaxSize(5, { message: WEEKS_MESSAGE })
  @IsInt({ each: true, message: WEEKS_MESSAGE })
  @Min(1, { each: true, message: WEEKS_MESSAGE })
  @Max(5, { each: true, message: WEEKS_MESSAGE })
  weeksOfMonth?: number[];

  @IsString()
  @Trim()
  @MinLength(2, { message: 'Ingresá el nombre del cliente.' })
  @MaxLength(PERSON_NAME_MAX, { message: PERSON_NAME_TOO_LONG })
  @Matches(PERSON_NAME, { message: PERSON_NAME_MESSAGE })
  customerName!: string;

  @IsString()
  @MaxLength(30)
  customerPhone!: string;

  /** Cómo lo ve el encargado, ej. "Los del laburo". */
  @IsOptional()
  @IsString()
  @TrimToUndefined()
  @MaxLength(60, { message: 'El nombre del turno fijo puede tener hasta 60 letras.' })
  label?: string;

  /** Sin cargar: el precio de la franja de cada fecha. */
  @IsOptional()
  @IsInt({ message: 'El precio tiene que ser un número entero.' })
  @Min(0, { message: 'El precio no puede ser negativo.' })
  @Max(100_000_000, { message: 'El precio puede ser de hasta $100.000.000.' })
  price?: number;

  /** Fecha local desde la que rige. Sin cargar: hoy. */
  @IsOptional()
  @Matches(DATE, { message: DATE_MESSAGE })
  startsOn?: string;

  /** Última fecha local en que rige. Sin cargar: sin fecha de fin. */
  @IsOptional()
  @Matches(DATE, { message: DATE_MESSAGE })
  endsOn?: string;
}

export class SkipDateDto {
  @Matches(DATE, { message: DATE_MESSAGE })
  date!: string;
}

/** Cambia una sola fecha. Lo que no se manda queda como estaba. */
export class MoveDateDto {
  @IsOptional()
  @IsUUID('4', { message: 'Cancha inválida.' })
  courtId?: string;

  @IsOptional()
  @IsInt({ message: 'Elegí la hora.' })
  @Min(0, { message: 'Elegí la hora.' })
  // Desde 1440, la madrugada siguiente de una franja nocturna ("el jueves a las 00:30" es la noche del jueves).
  @Max(2879, { message: 'Elegí la hora.' })
  startMinute?: number;

  @IsOptional()
  @IsInt({ message: 'La duración tiene que ser un número entero de minutos.' })
  @Min(15, { message: 'La duración mínima es de 15 minutos.' })
  @Max(300, { message: 'La duración máxima es de 5 horas.' })
  durationMinutes?: number;
}

/** Mandado: se cambia. Sin mandar: queda como estaba. `null` solo vale donde se puede borrar (nombre y precio). */
const sent = (key: keyof UpdateRecurringBookingDto) => (o: UpdateRecurringBookingDto) => o[key] !== undefined;
/** Cliente: nombre y teléfono van juntos (el cliente se identifica por teléfono). */
const customerSent = (o: UpdateRecurringBookingDto) => o.customerName !== undefined || o.customerPhone !== undefined;

/**
 * Edición de un turno fijo. Si cambia día, hora, duración o cancha, se reagendan sus fechas futuras; si cambia solo
 * el cliente, el nombre o el precio, se actualizan sin cancelarlas.
 */
export class UpdateRecurringBookingDto {
  /** Desde qué fecha local rige el cambio (las anteriores quedan como están). Sin mandar: desde ya. */
  @IsOptional()
  @Matches(DATE, { message: DATE_MESSAGE })
  fromDate?: string;

  @ValidateIf(sent('courtId'))
  @IsUUID('4', { message: 'Cancha inválida.' })
  courtId?: string;

  @ValidateIf(sent('dayOfWeek'))
  @IsInt({ message: 'Elegí un día de la semana.' })
  @Min(0, { message: 'Elegí un día de la semana.' })
  @Max(6, { message: 'Elegí un día de la semana.' })
  dayOfWeek?: number;

  @ValidateIf(sent('startMinute'))
  @IsInt({ message: 'Elegí la hora.' })
  @Min(0, { message: 'Elegí la hora.' })
  @Max(1439, { message: 'Elegí la hora.' })
  startMinute?: number;

  @ValidateIf(sent('durationMinutes'))
  @IsInt({ message: 'La duración tiene que ser un número entero de minutos.' })
  @Min(15, { message: 'La duración mínima es de 15 minutos.' })
  @Max(300, { message: 'La duración máxima es de 5 horas.' })
  durationMinutes?: number;

  /** Qué vez de ese día en el mes le toca (1 a 5). Sin mandar: quedan las que tenía (`null` no vale). */
  @ValidateIf(sent('weeksOfMonth'))
  @IsArray({ message: WEEKS_MESSAGE })
  @ArrayNotEmpty({ message: WEEKS_MESSAGE })
  @ArrayMaxSize(5, { message: WEEKS_MESSAGE })
  @IsInt({ each: true, message: WEEKS_MESSAGE })
  @Min(1, { each: true, message: WEEKS_MESSAGE })
  @Max(5, { each: true, message: WEEKS_MESSAGE })
  weeksOfMonth?: number[];

  @ValidateIf(customerSent)
  @IsString({ message: 'Ingresá el nombre del cliente.' })
  @Trim()
  @MinLength(2, { message: 'Ingresá el nombre del cliente.' })
  @MaxLength(PERSON_NAME_MAX, { message: PERSON_NAME_TOO_LONG })
  customerName?: string;

  @ValidateIf(customerSent)
  @IsString({ message: 'Ingresá el teléfono del cliente.' })
  @MaxLength(30)
  customerPhone?: string;

  /** `null` o vacío lo borra. */
  @IsOptional()
  @IsString()
  @TrimToNull()
  @MaxLength(60, { message: 'El nombre del turno fijo puede tener hasta 60 letras.' })
  label?: string | null;

  /** `null`: vuelve a usar el precio de la franja de cada fecha. */
  @IsOptional()
  @IsInt({ message: 'El precio tiene que ser un número entero.' })
  @Min(0, { message: 'El precio no puede ser negativo.' })
  @Max(100_000_000, { message: 'El precio puede ser de hasta $100.000.000.' })
  price?: number | null;
}
