import { Type } from 'class-transformer';
import { IsDate, Matches, MinDate } from 'class-validator';

export class NotificationsUntilDto {
  /** Fecha (`at`) de la notificación más nueva que la persona tiene en pantalla. */
  @Type(() => Date)
  @IsDate({ message: 'La fecha no es válida.' })
  @MinDate(new Date(0), { message: 'La fecha no es válida.' })
  until!: Date;
}

export class DismissNotificationDto {
  @Matches(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:(created|cancelled|conflict)$/, {
    message: 'La notificación no es válida.',
  })
  key!: string;
}
