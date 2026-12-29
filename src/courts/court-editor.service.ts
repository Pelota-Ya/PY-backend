import { HttpStatus, Injectable } from '@nestjs/common';
import { type EntityManager, In, IsNull, MoreThan, MoreThanOrEqual } from 'typeorm';
import { instantToLocalDate } from '@/availability/core/local-time';
import { currentFee, lockFee, recordFeeChange } from '@/billing/club-fees';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { Club } from '@/clubs/club.entity';
import { ApiError, notFound } from '@/common/api-error';
import { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { outsideSchedule, scheduleRules } from './core/court-rules';
import type { CourtDto, CreateCourtDto } from './court.dto';
import { Court } from './court.entity';
import { PriceRule } from './price-rule.entity';

const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new ApiError(HttpStatus.CONFLICT, code, message, details);

const courtFields = (d: CourtDto) => ({
  name: d.name,
  description: d.description ?? null,
  sportCode: d.sportCode,
  slotMinutes: d.slotMinutes,
});

export interface CourtUpdate {
  active: boolean;
  /** Guardar aunque queden turnos futuros fuera del horario nuevo (ya se le avisó a quien edita). */
  confirmOutside: boolean;
}

/**
 * Alta y edición de canchas con sus horarios y precios. La usan el admin (que audita) y el panel del club.
 * Corre dentro de la transacción de quien llama. Los turnos ya reservados conservan su precio y su hora.
 */
@Injectable()
export class CourtEditorService {
  /** null si la cancha ya existía: el reintento de un alta que sí se guardó no la duplica. */
  async create(em: EntityManager, clubId: string, { id, ...dto }: CreateCourtDto): Promise<Court | null> {
    const rules = scheduleRules(dto.schedule, dto.slotMinutes);
    // Lock del club: dos altas simultáneas no quedan con el mismo orden.
    if (!(await em.findOne(Club, { where: { id: clubId }, lock: { mode: 'pessimistic_write' } })))
      throw notFound('No encontramos ese club.');
    const existing = await em.findOneBy(Court, { id });
    if (existing?.clubId === clubId) return null;
    if (existing) throw conflict('COURT_ID_TAKEN', 'No pudimos crear la cancha. Actualizá la página y probá de nuevo.');
    const fee = await currentFee(em, clubId);
    const sortOrder = (await em.countBy(Court, { clubId })) + 1;
    const court = em.create(Court, { id, clubId, sortOrder, ...courtFields(dto) });
    // `insert` y no `save`: con el id de una cancha de otro club, `save` la pisaría y se la pasaría a este.
    await em.insert(Court, court);
    await em.insert(
      PriceRule,
      rules.map((r) => ({ ...r, courtId: court.id })),
    );
    await recordFeeChange(em, clubId, fee);
    return court;
  }

  /** Reemplaza datos y horarios. Devuelve cómo estaba antes (para auditar). */
  async update(
    em: EntityManager,
    clubId: string,
    courtId: string,
    dto: CourtDto,
    { active, confirmOutside }: CourtUpdate,
  ) {
    const rules = scheduleRules(dto.schedule, dto.slotMinutes);
    const court = await em.findOne(Court, { where: { id: courtId, clubId }, lock: { mode: 'pessimistic_write' } });
    if (!court) throw notFound('No encontramos esa cancha.');
    const previous = await em.findBy(PriceRule, { courtId });
    const now = new Date();
    const upcoming = { courtId, kind: 'booking' as const, status: In(ACTIVE_STATUSES), startsAt: MoreThan(now) };

    // Los que ya terminaron (endsOn pasado) no cuentan: no hay nada que cancelar.
    const { timezone } = await em.findOneByOrFail(Club, { id: clubId });
    const running = [
      { courtId, active: true, endsOn: IsNull() },
      { courtId, active: true, endsOn: MoreThanOrEqual(instantToLocalDate(now, timezone)) },
    ];

    if (court.active && !active) {
      // Un turno fijo seguiría creando reservas en una cancha que la agenda ya no muestra.
      if (
        (await em.existsBy(Booking, { courtId, status: In(ACTIVE_STATUSES), endsAt: MoreThan(now) })) ||
        (await em.existsBy(RecurringBooking, running))
      ) {
        throw conflict(
          'COURT_HAS_BOOKINGS',
          'La cancha tiene turnos por jugar o turnos fijos. Cancelalos antes de desactivarla.',
        );
      }
    } else if (active && !confirmOutside) {
      const [bookings, recurring] = await Promise.all([
        em.find(Booking, { where: upcoming, select: { startsAt: true, endsAt: true } }),
        em.find(RecurringBooking, {
          where: running,
          select: { dayOfWeek: true, startMinute: true, durationMinutes: true },
        }),
      ]);
      const outside = outsideSchedule(rules, timezone, bookings, recurring, previous);
      const total = outside.bookings + outside.recurring;
      if (total > 0) {
        throw conflict(
          'BOOKINGS_OUTSIDE_SCHEDULE',
          total === 1
            ? 'Queda 1 turno fuera del horario nuevo. Sigue en pie: si hace falta, cancelalo desde la agenda.'
            : `Quedan ${total} turnos fuera del horario nuevo. Siguen en pie: si hace falta, cancelalos desde la agenda.`,
          outside,
        );
      }
    }

    const fee = await lockFee(em, clubId);
    const before = { ...court, schedule: previous };
    await em.update(Court, { id: courtId }, { ...courtFields(dto), active });
    await em.delete(PriceRule, { courtId });
    await em.insert(
      PriceRule,
      rules.map((r) => ({ ...r, courtId })),
    );
    await recordFeeChange(em, clubId, fee);
    return { before };
  }
}
