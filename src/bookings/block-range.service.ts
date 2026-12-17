import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In, LessThan, MoreThan, MoreThanOrEqual } from 'typeorm';
import { instantToLocalDate, isValidLocalDate } from '@/availability/core/local-time';
import type { Club } from '@/clubs/club.entity';
import { ApiError, isPgError, notFound, PG } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import type { RecurringBooking } from '@/recurring-bookings/recurring-booking.entity';
import { findUnscheduledDates } from '@/recurring-bookings/recurring-clash-finder';
import { ACTIVE_STATUSES, Booking } from './booking.entity';
import {
  affectedBy,
  type BlockWindow,
  blockWindows,
  clipWindows,
  daysInRange,
  MAX_BLOCK_DAYS,
  MAX_AFFECTED,
  MAX_BLOCK_WINDOWS,
  nextQuarter,
} from './core/block-range';

export interface BlockRangeInput {
  courtIds: string[];
  fromDate: string;
  toDate: string;
  allDay: boolean;
  startTime?: string;
  endTime?: string;
  reason: string;
}

interface Plan {
  windows: BlockWindow[];
  affected: Booking[];
}

const badRange = (message: string) => new ApiError(HttpStatus.BAD_REQUEST, 'BAD_RANGE', message);
const stale = () =>
  new ApiError(HttpStatus.CONFLICT, 'BLOCK_PREVIEW_STALE', 'Entró un turno nuevo en ese rango. Revisalo de nuevo.');
const tooMany = () => badRange('Son demasiados bloqueos juntos. Elegí menos canchas o menos días.');
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/**
 * "Bloquear varios" (lluvia, feriado, vacaciones): bloquea varias canchas y días de una vez y cancela los turnos
 * que caen adentro. El encargado ve antes qué turnos se cancelan (preview) y bloquear solo sigue si siguen siendo
 * esos: si entró uno nuevo, no se guarda nada (BLOCK_PREVIEW_STALE). Los bloqueos de una carga comparten
 * `block_group_id` para quitarlos todos juntos.
 */
@Injectable()
export class BlockRangeService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async preview(club: Club, input: BlockRangeInput, now = new Date()) {
    const plan = await this.plan(this.ds.manager, club, input, now);
    return { ...this.summary(plan), recurring: await this.coveredRecurring(club, plan.windows, now) };
  }

  /**
   * Turnos fijos con fechas que quedan tapadas y todavía no se agendaron: no están en `affected` (no hay nada que
   * cancelar) y el job no avisa por las fechas que tapa un bloqueo, así que se muestran acá.
   */
  private async coveredRecurring(club: Club, windows: BlockWindow[], now: Date) {
    const byRule = new Map<string, { rule: RecurringBooking; dates: string[] }>();
    for (const { rule, date } of await findUnscheduledDates(this.ds.manager, club.id, windows, club.timezone, now)) {
      const item = byRule.get(rule.id) ?? { rule, dates: [] };
      item.dates.push(date);
      byRule.set(rule.id, item);
    }
    return [...byRule.values()].map(({ rule, dates }) => ({
      recurringBookingId: rule.id,
      courtId: rule.courtId,
      label: rule.label,
      customerName: rule.customer.name,
      startMinute: rule.startMinute,
      durationMinutes: rule.durationMinutes,
      dates,
    }));
  }

  async create(
    club: Club,
    userId: string | null,
    input: BlockRangeInput,
    confirmCancelIds: string[],
    now = new Date(),
  ) {
    const groupId = randomUUID();
    let plan: Plan;
    try {
      plan = await this.ds.transaction(async (em) => {
        // Dos "Bloquear varios" del mismo club, uno detrás del otro (los turnos web los frena la constraint).
        await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`block-range:${club.id}`]);
        const p = await this.plan(em, club, input, now);
        const expected = [...new Set(confirmCancelIds)].sort();
        const actual = p.affected.map((b) => b.id).sort();
        if (expected.join() !== actual.join()) throw stale();
        if (p.affected.length > 0) {
          // Cada turno tiene que seguir donde el encargado lo vio: si en el medio lo movieron de hora o de cancha,
          // no se cancela en su lugar nuevo (no lo vio) y no se guarda nada.
          const rows = await em.query<[{ id: string }[], number]>(
            `UPDATE bookings b SET status = 'cancelled', cancelled_at = $1, cancelled_by = 'club',
               cancelled_by_user_id = $8
             FROM unnest($2::uuid[], $3::uuid[], $4::timestamptz[], $5::timestamptz[]) AS v(id, court_id, starts_at, ends_at)
             WHERE b.id = v.id AND b.club_id = $6 AND b.court_id = v.court_id AND b.starts_at = v.starts_at
               AND b.ends_at = v.ends_at AND b.status = ANY($7)
             RETURNING b.id`,
            [
              now,
              p.affected.map((b) => b.id),
              p.affected.map((b) => b.courtId),
              p.affected.map((b) => b.startsAt),
              p.affected.map((b) => b.endsAt),
              club.id,
              ACTIVE_STATUSES,
              userId,
            ],
          );
          if (rows[1] !== p.affected.length) throw stale();
        }
        const repo = em.getRepository(Booking);
        await repo.insert(
          p.windows.map((w) =>
            repo.create({
              clubId: club.id,
              courtId: w.courtId,
              customerId: null,
              startsAt: w.startsAt,
              endsAt: w.endsAt,
              price: null,
              kind: 'block',
              source: 'manual',
              status: 'confirmed',
              blockReason: input.reason,
              blockGroupId: groupId,
              createdByUserId: userId,
              code: null,
            }),
          ),
        );
        return p;
      });
    } catch (e) {
      // Entró un turno web entre la lectura y el INSERT: la constraint lo frena y no queda nada a medias.
      if (isPgError(e, PG.EXCLUSION_VIOLATION)) throw stale();
      throw e;
    }
    const cancelled = plan.affected.length
      ? await this.ds.getRepository(Booking).find({
          where: { id: In(plan.affected.map((b) => b.id)) },
          relations: { customer: true },
          order: { startsAt: 'ASC' },
        })
      : [];
    return { groupId, created: plan.windows.length, cancelled };
  }

  /** Lo que muestra el detalle de un bloqueo del grupo: qué canchas y qué días abarca lo que sigue activo. */
  async group(club: Club, groupId: string) {
    const rows = await this.ds.getRepository(Booking).find({
      where: { clubId: club.id, blockGroupId: groupId, kind: 'block', status: In(ACTIVE_STATUSES) },
      order: { startsAt: 'ASC' },
    });
    if (rows.length === 0) throw notFound('Ese bloqueo ya no está.');
    const dates = rows.map((b) => instantToLocalDate(b.startsAt, club.timezone)).sort();
    return {
      groupId,
      reason: rows[0].blockReason,
      courtIds: [...new Set(rows.map((b) => b.courtId))],
      fromDate: dates[0],
      toDate: dates[dates.length - 1],
      blocks: rows.length,
    };
  }

  /**
   * Quita todo el grupo desde ahora. Lo que ya pasó queda como historial: el bloqueo en curso se corta en el próximo
   * cuarto de hora (la agenda sigue mostrando que estuvo bloqueada desde la mañana) y los que no empezaron se quitan.
   */
  async removeGroup(club: Club, userId: string, groupId: string, now = new Date()) {
    const cut = nextQuarter(now);
    return this.ds.transaction(async (em) => {
      const repo = em.getRepository(Booking);
      const where = { clubId: club.id, blockGroupId: groupId, kind: 'block' as const, status: In(ACTIVE_STATUSES) };
      const cancelled = await repo.update(
        { ...where, startsAt: MoreThanOrEqual(now) },
        { status: 'cancelled', cancelledAt: now, cancelledBy: 'club', cancelledByUserId: userId },
      );
      const cutShort = await repo.update({ ...where, startsAt: LessThan(now), endsAt: MoreThan(cut) }, { endsAt: cut });
      const removed = (cancelled.affected ?? 0) + (cutShort.affected ?? 0);
      if (!removed) throw notFound('Ese bloqueo ya no está.');
      return { removed };
    });
  }

  private async plan(em: EntityManager, club: Club, input: BlockRangeInput, now: Date): Promise<Plan> {
    const { fromDate, toDate } = input;
    if (!isValidLocalDate(fromDate) || !isValidLocalDate(toDate)) throw badRange('Revisá las fechas.');
    if (toDate < fromDate) throw badRange('La fecha "hasta" tiene que ser igual o posterior a "desde".');
    if (daysInRange(fromDate, toDate) > MAX_BLOCK_DAYS) {
      throw badRange(`Se pueden bloquear hasta ${MAX_BLOCK_DAYS} días por vez.`);
    }
    if (fromDate < instantToLocalDate(now, club.timezone)) {
      throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'PAST_DATE', 'No se pueden bloquear días que ya pasaron.');
    }
    const hours = input.allDay
      ? null
      : (() => {
          if (!input.startTime || !input.endTime) throw badRange('Elegí desde y hasta qué hora.');
          if (input.startTime === input.endTime) throw badRange('El horario tiene que durar algo.');
          return { startMinute: minutes(input.startTime), endMinute: minutes(input.endTime) };
        })();

    const courtIds = [...new Set(input.courtIds)];
    const courts = await em.getRepository(Court).find({
      where: { clubId: club.id, id: In(courtIds) },
      relations: { priceRules: true },
    });
    if (courts.length !== courtIds.length) throw notFound('No encontramos esa cancha.');

    const raw = blockWindows(
      courts.map((c) => ({ courtId: c.id, rules: c.priceRules })),
      { fromDate, toDate, hours },
      club.timezone,
    );
    // Antes de leer las reservas: con muchas canchas y días, no hace falta traerlas para rechazarlo.
    if (raw.length > MAX_BLOCK_WINDOWS) throw tooMany();
    // Lo que ya ocupa esas canchas en el rango (con margen para las franjas que cruzan la medianoche).
    const existing = raw.length
      ? await em.getRepository(Booking).find({
          where: {
            clubId: club.id,
            courtId: In(courtIds),
            status: In(ACTIVE_STATUSES),
            startsAt: LessThan(raw.reduce((max, w) => (w.endsAt > max ? w.endsAt : max), raw[0].endsAt)),
            endsAt: MoreThan(raw.reduce((min, w) => (w.startsAt < min ? w.startsAt : min), raw[0].startsAt)),
          },
          relations: { customer: true },
          order: { startsAt: 'ASC' },
        })
      : [];
    // Se respetan los bloqueos que ya están y los turnos que ya empezaron (no se cancela lo que se está jugando).
    const keep = existing.filter((b) => b.kind === 'block' || b.startsAt < now);
    const windows = clipWindows(raw, keep, now);
    if (windows.length === 0) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'NOTHING_TO_BLOCK',
        'No hay nada para bloquear: las canchas están cerradas o ya bloqueadas en ese horario.',
      );
    }
    if (windows.length > MAX_BLOCK_WINDOWS) throw tooMany();
    const affected = affectedBy(
      windows,
      existing.filter((b) => b.kind === 'booking' && b.startsAt >= now),
    );
    if (affected.length > MAX_AFFECTED) {
      throw badRange(`Se cancelarían más de ${MAX_AFFECTED} turnos. Elegí menos canchas o menos días.`);
    }
    return { windows, affected };
  }

  private summary(plan: Plan) {
    const dates = [...new Set(plan.windows.map((w) => w.date))].sort();
    return {
      blocks: plan.windows.length,
      courtIds: [...new Set(plan.windows.map((w) => w.courtId))],
      fromDate: dates[0],
      toDate: dates[dates.length - 1],
      affected: plan.affected,
    };
  }
}
