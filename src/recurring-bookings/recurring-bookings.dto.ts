import { IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { Trim, TrimToUndefined } from '@/common/transforms';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = 'La fecha tiene que tener el formato AAAA-MM-DD.';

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

  @IsString()
  @Trim()
  @Length(2, 60, { message: 'Ingresá el nombre del cliente.' })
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
