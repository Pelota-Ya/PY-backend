import { Controller, Get, HttpStatus } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Public } from '@/auth/decorators';
import { ApiError } from '@/common/api-error';
import { RecurringMaterializerService } from '@/recurring-bookings/recurring-materializer.service';

@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly materializer: RecurringMaterializerService,
  ) {}

  @Get()
  async health() {
    await this.ds.query('SELECT 1');
    return { status: 'ok' };
  }

  /**
   * Para un monitor aparte que nos avise (UptimeRobot). No va en `/health`: ese lo usa el hosting para saber si la API
   * atiende, y un job atrasado no puede sacarla de servicio.
   */
  @Get('jobs')
  jobs() {
    if (!this.materializer.isUpToDate())
      throw new ApiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'JOBS_STALE',
        'El job de turnos fijos falló o hace más de un día que no corre. Mirá los logs de la API.',
      );
    return { status: 'ok' };
  }
}
