import { IsEmail, IsJWT, IsNotEmpty, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { SetPasswordDto } from '@/auth/password-link/password-link.controller';
import { PERSON_NAME, PERSON_NAME_MAX, PERSON_NAME_MESSAGE, PERSON_NAME_TOO_LONG } from '@/common/person-name';
import { MANAGE_TOKEN } from '@/common/tokens';
import { Trim } from '@/common/transforms';

export class GoogleLoginDto {
  @IsJWT()
  @MaxLength(4096)
  credential!: string;
}

export class PlayerLoginDto {
  @Trim()
  @IsEmail({}, { message: 'Ingresá un email válido.' })
  email!: string;

  @IsString()
  @MinLength(1, { message: 'Ingresá tu contraseña.' })
  @MaxLength(200)
  password!: string;
}

export class RegisterPlayerDto extends SetPasswordDto {
  @Trim()
  @IsNotEmpty({ message: 'Ingresá tu nombre.' })
  @MaxLength(PERSON_NAME_MAX, { message: PERSON_NAME_TOO_LONG })
  @Matches(PERSON_NAME, { message: PERSON_NAME_MESSAGE })
  name!: string;

  @Trim()
  @IsEmail({}, { message: 'Ingresá un email válido.' })
  email!: string;
}

export class UpdatePlayerDto {
  @Trim()
  @IsNotEmpty({ message: 'Ingresá tu nombre.' })
  @MaxLength(PERSON_NAME_MAX, { message: PERSON_NAME_TOO_LONG })
  @Matches(PERSON_NAME, { message: PERSON_NAME_MESSAGE })
  name!: string;

  @IsString()
  @MaxLength(30)
  phone!: string;
}

export class LinkBookingDto {
  @Matches(MANAGE_TOKEN, { message: 'El link de la reserva no es válido.' })
  manageToken!: string;
}

export class CancelPlayerBookingDto {
  @IsUUID()
  bookingId!: string;
}
