import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class AgendaQueryDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha tiene que tener el formato AAAA-MM-DD.' })
  date!: string;
}

const tz = /(Z|[+-]\d{2}:\d{2})$/;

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
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Length(2, 60, { message: 'Ingresá el nombre del cliente.' })
  customerName?: string;

  @ValidateIf((o: CreateManualBookingDto) => o.kind === 'booking')
  @IsString()
  @MaxLength(30)
  customerPhone?: string;

  @IsOptional()
  @IsInt({ message: 'El precio tiene que ser un número entero.' })
  @Min(0)
  price?: number;

  @ValidateIf((o: CreateManualBookingDto) => o.kind === 'block')
  @IsString()
  @Length(2, 80, { message: 'Contá el motivo del bloqueo.' })
  blockReason?: string;
}
