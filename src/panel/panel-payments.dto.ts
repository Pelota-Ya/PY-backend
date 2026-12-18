import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import { TURN_PAYMENT_METHODS, type TurnPaymentMethod } from '@/payments/payment.entity';

const PLAYERS_MESSAGE = 'La cantidad de jugadores tiene que ser entre 1 y 50.';

export class BookingPlayersDto {
  @IsInt({ message: PLAYERS_MESSAGE })
  @Min(1, { message: PLAYERS_MESSAGE })
  @Max(50, { message: PLAYERS_MESSAGE })
  players!: number;
}

export class CreatePaymentDto extends BookingPlayersDto {
  @IsIn(TURN_PAYMENT_METHODS, { message: 'Elegí efectivo o transferencia.' })
  method!: TurnPaymentMethod;

  /** Lo que el panel mostraba como pagado: si ya no es eso, alguien anotó otro pago y no se suma de nuevo. */
  @IsInt({ message: 'Actualizá la agenda y probá de nuevo.' })
  @Min(0, { message: 'Actualizá la agenda y probá de nuevo.' })
  expectedPaid!: number;

  /** Sin monto, la API calcula la parte de esos jugadores. */
  @IsOptional()
  @IsInt({ message: 'El monto tiene que ser en pesos, sin centavos.' })
  @Min(1, { message: 'El monto tiene que ser mayor a cero.' })
  @Max(100_000_000, { message: 'El monto es demasiado alto.' })
  amount?: number;
}

export class PendingPaymentsQueryDto {
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, {
    message: 'La fecha tiene que tener el formato AAAA-MM-DD.',
  })
  date?: string;
}
