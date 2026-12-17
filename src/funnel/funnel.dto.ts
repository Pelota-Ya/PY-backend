import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { STATS_PERIODS, type StatsPeriod } from '@/stats/core/periods';
import {
  CONFIRM_ERRORS,
  type ConfirmError,
  type Device,
  DEVICES,
  VISIT_EVENTS,
  type VisitEventName,
} from './core/events';

const MAX_EVENTS = 20;

export class VisitEventDto {
  @IsInt({ message: 'Orden inválido.' })
  @Min(0, { message: 'Orden inválido.' })
  @Max(200, { message: 'Orden inválido.' })
  seq!: number;

  @IsIn(VISIT_EVENTS, { message: 'Evento inválido.' })
  name!: VisitEventName;

  @IsOptional()
  @IsIn(CONFIRM_ERRORS, { message: 'Motivo inválido.' })
  detail?: ConfirmError;

  @IsInt({ message: 'Tiempo inválido.' })
  @Min(0, { message: 'Tiempo inválido.' })
  @Max(86_400, { message: 'Tiempo inválido.' })
  elapsedSeconds!: number;
}

export class RecordVisitDto {
  @IsUUID('4', { message: 'Visita inválida.' })
  visitId!: string;

  @IsIn(DEVICES, { message: 'Dispositivo inválido.' })
  device!: Device;

  @IsArray({ message: 'Eventos inválidos.' })
  @ArrayMinSize(1, { message: 'Mandá al menos un evento.' })
  @ArrayMaxSize(MAX_EVENTS, { message: `Mandá hasta ${MAX_EVENTS} eventos por vez.` })
  // Una lista adentro de otra pasa ValidateNested y recién explota en la base.
  @IsObject({ each: true, message: 'Eventos inválidos.' })
  @ValidateNested({ each: true })
  @Type(() => VisitEventDto)
  // ArrayMaxSize no frena a ValidateNested: sin el corte, un envío con miles de eventos traba la API validándolos.
  @Transform(({ value }: { value: unknown }) => (Array.isArray(value) ? value.slice(0, MAX_EVENTS + 1) : value))
  events!: VisitEventDto[];
}

export class FunnelListDto {
  @IsOptional()
  @IsIn(STATS_PERIODS, { message: 'Período inválido.' })
  period: StatsPeriod = 'last_4_weeks';
}

export class ClubFunnelDto extends FunnelListDto {
  @IsOptional()
  @IsIn(DEVICES, { message: 'Dispositivo inválido.' })
  device?: Device;
}
