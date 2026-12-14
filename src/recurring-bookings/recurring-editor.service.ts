import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, MoreThan } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { slotTaken } from '@/bookings/booking-insert';
import type { Club } from '@/clubs/club.entity';
import { isPgError, notFound, PG } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { CustomersService } from '@/customers/customers.service';
import { assertFitsSchedule, assertHasDates } from './assert-fits-schedule';
import { nextSchedule, planReschedule, type Schedule, scheduleChanged } from './core/reschedule';
import type { RecurringRule } from './occurrences';
import { findClashes } from './recurring-clash-finder';
import type { UpdateRecurringBookingDto } from './recurring-bookings.dto';
import { RecurringBooking } from './recurring-booking.entity';
import { RecurringBookingsService } from './recurring-bookings.service';
import { RecurringConflict } from './recurring-conflict.entity';
import { badDuration, clashError, courtInactive, notActive, ruleNotFound } from './recurring-errors';
import { RecurringMaterializerService } from './recurring-materializer.service';

/**
 * Edición de un turno fijo sin darlo de baja. Si cambia el horario (día, hora, duración o cancha), sus fechas futuras
 * se reagendan con las mismas reglas que el alta: si alguna fecha nueva choca, no se guarda nada. Si cambia solo el
 * cliente, el nombre o el precio, sus fechas futuras se actualizan sin cancelarlas.
 */
@Injectable()
export class RecurringEditorService {
  private readonly logger = new Logger(RecurringEditorService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly availability: AvailabilityService,
    private readonly customers: CustomersService,
    private readonly materializer: RecurringMaterializerService,
    private readonly recurring: RecurringBookingsService,
  ) {}

  async update(club: Club, id: string, dto: UpdateRecurringBookingDto, now = new Date()) {
    const today = this.availability.today(club, now);
    const tz = club.timezone;
    let rescheduled = false;
    let cancelledCount = 0;
    try {
      await this.ds.transaction(async (em) => {
        // El cliente primero, como la reserva web y la aprobación de pedidos (cliente → … → cancha): con el orden
        // inverso, una edición y una aprobación del mismo teléfono en la misma cancha se trababan entre sí.
        const newCustomer =
          dto.customerPhone !== undefined
            ? await this.customers.upsertByPhone(
                club.id,
                dto.customerName ?? '',
                dto.customerPhone,
                { overwriteName: true },
                em,
              )
            : null;
        // Lock de la regla: el job la lee con lock compartido antes de agendar cada fecha y, si cambió, deja de agendar.
        const current = await em.findOne(RecurringBooking, {
          where: { id, clubId: club.id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!current) throw ruleNotFound();
        if (!current.active || (current.endsOn !== null && current.endsOn < today)) throw notActive();

        const schedule = nextSchedule(current, dto);
        rescheduled = scheduleChanged(current, schedule);
        const rule: RecurringRule = { ...schedule, startsOn: current.startsOn, endsOn: current.endsOn };
        if (rescheduled) await this.assertCanMove(em, club, id, schedule, rule, today, now);

        const customerId = newCustomer?.id ?? current.customerId;
        const price = dto.price !== undefined ? dto.price : current.price;
        const label = dto.label !== undefined ? dto.label : current.label;
        await em.update(RecurringBooking, { id }, { ...schedule, customerId, price, label });

        // Fechas futuras ya guardadas: agendadas, salteadas o fechas de un pedido web que se hizo fijo.
        const rows = await em.find(Booking, { where: { recurringBookingId: id, startsAt: MoreThan(now) } });
        const plan = rescheduled
          ? planReschedule(
              rows.map((row) => Object.assign(row, { skipped: !ACTIVE_STATUSES.includes(row.status) })),
              rule,
              tz,
            )
          : { keep: rows.map((row) => ({ row, startsAt: row.startsAt, endsAt: row.endsAt })), drop: [] };
        for (const row of plan.drop) {
          if (ACTIVE_STATUSES.includes(row.status)) cancelledCount++;
          // Deja de ser fecha del turno fijo: así el horario nuevo puede usar esa misma hora sin chocar con el índice
          // único (turno fijo, inicio), y una salteada del horario viejo no saltea nada del nuevo.
          await em.update(
            Booking,
            { id: row.id },
            {
              recurringBookingId: null,
              ...(ACTIVE_STATUSES.includes(row.status) && {
                status: 'cancelled' as const,
                cancelledAt: now,
                cancelledBy: 'club' as const,
              }),
            },
          );
        }
        for (const { row, startsAt, endsAt } of plan.keep) {
          // Las salteadas siguen salteadas (se mudan al horario nuevo de ese día, para que el job no las agende).
          const active = ACTIVE_STATUSES.includes(row.status);
          // El precio de una fecha queda congelado: cambia si se mandó uno nuevo o si la fecha se movió (otra hora,
          // otro largo u otra cancha). Sacar o sumar semanas no toca las fechas que se conservan.
          const moved =
            row.courtId !== schedule.courtId ||
            row.startsAt.getTime() !== startsAt.getTime() ||
            row.endsAt.getTime() !== endsAt.getTime();
          const repriced = dto.price !== undefined || moved;
          await em.update(
            Booking,
            { id: row.id },
            {
              courtId: schedule.courtId,
              startsAt,
              endsAt,
              ...(active && { customerId }),
              ...(active &&
                repriced && {
                  // Sin franja en ese horario (se achicó después del alta): conserva el precio que tenía.
                  price: price ?? (await this.availability.priceAt(club, schedule.courtId, startsAt)) ?? row.price,
                }),
            },
          );
        }
        // Los avisos de choque eran del horario viejo.
        if (rescheduled) {
          await em.update(
            RecurringConflict,
            { recurringBookingId: id, resolved: false, startsAt: MoreThan(now) },
            { resolved: true },
          );
        }
      });
    } catch (e) {
      // Una fecha conservada que se mudó de cancha se pisó con una reserva que entró recién (la constraint manda).
      if (isPgError(e, PG.EXCLUSION_VIOLATION)) throw slotTaken();
      throw e;
    }

    if (rescheduled) await this.materialize(id, now);
    return { recurringBooking: await this.recurring.one(club, id, now), cancelledCount };
  }

  /** El horario nuevo tiene que poder agendarse entero, con las mismas reglas que el alta. */
  private async assertCanMove(
    em: EntityManager,
    club: Club,
    id: string,
    schedule: Schedule,
    rule: RecurringRule,
    today: string,
    now: Date,
  ) {
    // Lock de la cancha nueva, como el alta: dos cambios a la vez no pasan los dos el chequeo de choques.
    await em.findOne(Court, { where: { id: schedule.courtId, clubId: club.id }, lock: { mode: 'pessimistic_write' } });
    const court = await em.findOne(Court, {
      where: { id: schedule.courtId, clubId: club.id },
      relations: { priceRules: true },
    });
    if (!court) throw notFound('No encontramos esa cancha.');
    if (!court.active) throw courtInactive();
    if (schedule.durationMinutes % 15 !== 0) throw badDuration();
    assertHasDates(rule, rule.startsOn > today ? rule.startsOn : today, club.timezone, now);
    assertFitsSchedule(court.priceRules, rule);
    const clashes = await findClashes(em, court.id, rule, club.timezone, today, now, { ignoreRecurringId: id });
    if (clashes.length > 0) throw clashError(clashes, club.timezone);
  }

  /** Agenda en el momento las fechas del horario nuevo (las que se conservaron ya están y no se duplican). */
  private async materialize(id: string, now: Date) {
    const saved = await this.ds
      .getRepository(RecurringBooking)
      .findOneOrFail({ where: { id }, relations: { club: true } });
    try {
      await this.materializer.materializeOne(saved, now);
    } catch (e) {
      // El cambio ya quedó guardado: si falla agendar ahora, las agenda el job de la noche.
      this.logger.error(
        `Turno fijo ${id}: no se pudieron agendar sus fechas al editarlo`,
        e instanceof Error ? e.stack : undefined,
      );
    }
  }
}
