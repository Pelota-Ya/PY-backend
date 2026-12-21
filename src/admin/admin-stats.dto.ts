import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { STATS_PERIODS, type StatsPeriod } from '@/stats/core/periods';

export class WeeklyBookingsDto {
  @IsOptional()
  @IsUUID('all', { message: 'Club inválido.' })
  clubId?: string;
}

/** Período de las estadísticas del Inicio (ocupación y demanda). */
export class OccupancyDto {
  @IsOptional()
  @IsIn(STATS_PERIODS, { message: 'Período inválido.' })
  period?: StatsPeriod;
}
