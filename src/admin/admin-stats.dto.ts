import { IsOptional, IsUUID } from 'class-validator';

export class WeeklyBookingsDto {
  @IsOptional()
  @IsUUID('all', { message: 'Club inválido.' })
  clubId?: string;
}
