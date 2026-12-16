import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, MoreThanOrEqual, Repository } from 'typeorm';
import { Club } from '@/clubs/club.entity';
import { ACTIVE_STATUSES, Booking } from './booking.entity';

export const MAX_BATCH_CANCEL = 50;

export interface BurstAlert {
  count: number;
  since: Date;
  bookings: Booking[];
}

/**
 * Alerta de ráfaga: muchas reservas web de números nuevos en poco tiempo (posible acaparamiento).
 * Se calcula al leer (sin tabla de alertas): reservas web activas con foto "new" creadas dentro de la ventana del club
 * y después del último "Está todo bien" del encargado.
 */
@Injectable()
export class BurstAlertService {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(Club) private readonly clubs: Repository<Club>,
  ) {}

  async alerts(club: Club, now = new Date()) {
    const windowStart = new Date(now.getTime() - club.burstWindowMinutes * 60_000);
    const since = club.burstAckAt && club.burstAckAt > windowStart ? club.burstAckAt : windowStart;

    const [recent, [nextPending, pendingApprovals]] = await Promise.all([
      this.bookings.find({
        where: {
          clubId: club.id,
          source: 'web',
          customerTier: 'new',
          status: In(ACTIVE_STATUSES),
          createdAt: MoreThan(since),
        },
        relations: { customer: true },
        order: { createdAt: 'ASC' },
      }),
      // La más próxima va en el aviso: el encargado va directo al día en que tiene que aprobar.
      this.bookings.findAndCount({
        where: { clubId: club.id, status: 'pending_approval', startsAt: MoreThanOrEqual(now) },
        select: { id: true, startsAt: true },
        order: { startsAt: 'ASC' },
        take: 1,
      }),
    ]);

    // El aviso dice "desde las HH:MM": la hora de la primera reserva que cuenta, no el inicio de la ventana.
    const burst: BurstAlert | null =
      recent.length >= club.burstThreshold
        ? { count: recent.length, since: recent[0].createdAt, bookings: recent }
        : null;
    return { burst, pendingApprovals, nextPendingAt: nextPending[0]?.startsAt ?? null };
  }

  /** "Está todo bien": las reservas hasta ahora dejan de contar para la alerta. */
  async acknowledge(club: Club, now = new Date()) {
    await this.clubs.update({ id: club.id }, { burstAckAt: now });
  }

  /**
   * Cancela un lote de reservas WEB futuras del club (lo hace el club: no aplica la política de cancelación).
   * Ignora ids de otros clubes, turnos ya empezados (ensuciarían el historial de asistencia) y lo cargado por el club.
   */
  async cancelBatch(club: Club, bookingIds: string[], now = new Date()) {
    const ids = [...new Set(bookingIds)];
    const r = await this.bookings.update(
      {
        id: In(ids),
        clubId: club.id,
        kind: 'booking',
        source: 'web',
        status: In(ACTIVE_STATUSES),
        startsAt: MoreThan(now),
      },
      { status: 'cancelled', cancelledAt: now, cancelledBy: 'club' },
    );
    return { cancelled: r.affected ?? 0 };
  }
}
