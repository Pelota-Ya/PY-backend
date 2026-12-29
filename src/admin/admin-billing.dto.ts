import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import type { PaymentMethod } from '@/billing/club-payment.entity';
import { Trim, TrimToUndefined } from '@/common/transforms';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = { message: 'La fecha tiene que tener el formato AAAA-MM-DD.' };
const REASON = { message: 'Contá el motivo del cambio.' };
const REASON_MAX = { message: 'El motivo puede tener hasta 200 letras.' };
export const PAYMENT_METHODS: PaymentMethod[] = ['transfer', 'mercadopago', 'cash'];

export class TrialDto {
  /** null saca la prueba gratis. */
  @ValidateIf((_, v) => v !== null)
  @Matches(DATE, DATE_MESSAGE)
  @IsISO8601({ strict: true }, { message: 'Esa fecha no existe.' })
  trialEndsOn!: string | null;

  @Trim()
  @IsString()
  @MinLength(3, REASON)
  @MaxLength(200, REASON_MAX)
  reason!: string;
}

export class PaymentDto {
  @IsInt({ message: 'El monto va en pesos, sin decimales.' })
  @Min(1, { message: 'El monto tiene que ser mayor a cero.' })
  @Max(10_000_000, { message: 'El monto es demasiado alto. Revisalo.' })
  amount!: number;

  @IsIn(PAYMENT_METHODS, { message: 'Elegí cómo pagó.' })
  method!: PaymentMethod;

  @Matches(DATE, DATE_MESSAGE)
  @IsISO8601({ strict: true }, { message: 'Esa fecha no existe.' })
  paidOn!: string;

  @TrimToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(200, { message: 'La nota puede tener hasta 200 letras.' })
  note?: string;
}

export class ResetChargeDto {
  /** El mes que se está viendo (null: club sin prueba ni pagos). Si ya no es el que se cobra, la API responde 409. */
  @ValidateIf((_, v) => v !== null)
  @Matches(DATE, DATE_MESSAGE)
  @IsISO8601({ strict: true }, { message: 'Esa fecha no existe.' })
  periodFrom!: string | null;

  @Trim()
  @IsString()
  @MinLength(3, REASON)
  @MaxLength(200, REASON_MAX)
  reason!: string;
}

export class AdjustChargeDto extends ResetChargeDto {
  @IsInt({ message: 'El monto va en pesos, sin decimales.' })
  @Min(1, { message: 'El monto tiene que ser mayor a cero.' })
  @Max(10_000_000, { message: 'El monto es demasiado alto. Revisalo.' })
  amount!: number;
}

export class VoidPaymentDto {
  @Trim()
  @IsString()
  @MinLength(3, REASON)
  @MaxLength(200, REASON_MAX)
  reason!: string;
}
