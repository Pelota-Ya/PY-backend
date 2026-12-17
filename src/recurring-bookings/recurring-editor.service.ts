import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, MoreThan, MoreThanOrEqual } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { addLocalDays, localToInstant } from '@/availability/core/local-time';
import { ACTIVE_STATUSES, Booking } from '@/bookings/booking.entity';
import { slotTaken } from '@/bookings/booking-insert';
import type { Club } from '@/clubs/club.entity';
import { isPgError, PG } from '@/common/api-error';
import { Court } from '@/courts/court.entity';
import { CustomersService } from '@/customers/customers.service';
import { planReschedule } from './core/reschedule';
import type { UpdateRecurringBookingDto } from './recurring-bookings.dto';
import { RecurringBooking } from './recurring-booking.entity';
import { RecurringBookingsService } from './recurring-bookings.service';
import { RecurringConflict } from './recurring-conflict.entity';
import { assertCanMove, prepareEdit } from './recurring-edit-check';
import { lockRuleCustomer } from './recurring-occurrence';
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

  async update(club: Club, userId: string | null, id: string, dto: UpdateRecurringBookingDto, now = new Date()) {
    let movesDates = false;
    let cancelledCount = 0;
    // Si el cambio empieza más adelante, el turno fijo se parte: este sigue hasta entonces y `savedId` es el nuevo.
    let savedId = id;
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
        if (!newCustomer) await lockRuleCustomer(em, club.id, id);
        const edit = await prepareEdit(em, club, id, dto, now, true);
        const { current, schedule, rule, closeOn } = edit;
        movesDates = edit.movesDates;
        if (movesDates) {
          // Lock de la cancha nueva, como el alta: dos cambios a la vez no pasan los dos el chequeo de choques.
          await em.findOne(Court, {
            where: { id: schedule.courtId, clubId: club.id },
            lock: { mode: 'pessimistic_write' },
          });
          await assertCanMove(em, club, id, edit, now);
        }

        const customerId = newCustomer?.id ?? current.customerId;
        const price = dto.price !== undefined ? dto.price : current.price;
        const label = dto.label !== undefined ? dto.label : current.label;
        const saved = { ...rule, courtId: schedule.courtId, customerId, price, label };
        if (closeOn) {
          savedId = randomUUID();
          await em.update(RecurringBooking, { id }, { endsOn: closeOn });
          await em.insert(RecurringBooking, { ...saved, id: savedId, clubId: club.id });
        } else {
          await em.update(RecurringBooking, { id }, saved);
        }

        // Con "desde cuándo" más adelante, las fechas anteriores (aunque estén movidas) quedan como están.
        const startsLater = !!dto.fromDate && dto.fromDate > this.availability.today(club, now);
        // Fechas futuras ya guardadas: agendadas, movidas, salteadas o de un pedido web que se hizo fijo.
        const rows = await em.find(Booking, {
          where: {
            recurringBookingId: id,
            startsAt: MoreThan(now),
            // Una que ya empezaron a jugar (marcaron "Empezó" antes de hora) no se toca.
            startedAt: IsNull(),
            ...(startsLater && { occurrenceDate: MoreThanOrEqual(dto.fromDate!) }),
          },
        });
        const plan = movesDates
          ? planReschedule(
              rows.map((row) => Object.assign(row, { skipped: !ACTIVE_STATUSES.includes(row.status) })),
              rule,
              club.timezone,
            )
          : { keep: rows.map((row) => ({ row, startsAt: row.startsAt, endsAt: row.endsAt })), drop: [], moved: [] };
        for (const row of plan.drop) {
          if (ACTIVE_STATUSES.includes(row.status)) cancelledCount++;
          // Deja de ser fecha del turno fijo: así el horario nuevo puede agendar ese mismo día sin chocar con el índice
          // único (turno fijo, fecha), y una salteada del horario viejo no saltea nada del nuevo.
          await em.update(
            Booking,
            { id: row.id },
            {
              recurringBookingId: null,
              occurrenceDate: null,
              occurrenceMoved: false,
              ...(ACTIVE_STATUSES.includes(row.status) && {
                status: 'cancelled' as const,
                cancelledAt: now,
                cancelledBy: 'club' as const,
                cancelledByUserId: userId,
              }),
            },
          );
        }
        for (const { row, startsAt, endsAt } of plan.keep) {
          // Las salteadas siguen salteadas (se mudan al horario nuevo de ese día, para que el job no las agende).
          const active = ACTIVE_STATUSES.includes(row.status);
          const courtId = movesDates ? schedule.courtId : row.courtId;
          // El precio de una fecha queda congelado: cambia si se mandó uno nuevo o si la fecha se movió (otra hora,
          // otro largo u otra cancha). Sacar o sumar semanas no toca las fechas que se conservan.
          const moved =
            movesDates &&
            (row.courtId !== courtId ||
              row.startsAt.getTime() !== startsAt.getTime() ||
              row.endsAt.getTime() !== endsAt.getTime());
          const repriced = dto.price !== undefined || moved;
          await em.update(
            Booking,
            { id: row.id },
            {
              recurringBookingId: savedId,
              courtId,
              startsAt,
              endsAt,
              ...(movesDates && { occurrenceMoved: false }),
              // Quedó en otro horario: cuenta como un cambio de ese turno ("Cambiado" en la agenda).
              ...(moved && { movedAt: now, movedByUserId: userId }),
              ...(active && { customerId }),
              ...(active &&
                repriced && {
                  // Sin franja en ese horario (se achicó después del alta): conserva el precio que tenía.
                  price: price ?? (await this.availability.priceAt(club, courtId, startsAt)) ?? row.price,
                }),
            },
          );
        }
        // Las que el encargado movió a mano quedan a la hora que acordó: solo cambian de cliente o de precio.
        for (const row of plan.moved) {
          await em.update(
            Booking,
            { id: row.id },
            {
              recurringBookingId: savedId,
              customerId,
              ...(dto.price !== undefined && {
                price: dto.price ?? (await this.availability.priceAt(club, row.courtId, row.startsAt)) ?? row.price,
              }),
            },
          );
        }
        // Los avisos de choque eran del horario viejo.
        if (movesDates) {
          await em.update(
            RecurringConflict,
            {
              recurringBookingId: id,
              resolved: false,
              startsAt: closeOn
                ? MoreThanOrEqual(localToInstant(addLocalDays(closeOn, 1), 0, club.timezone))
                : MoreThan(now),
            },
            { resolved: true },
          );
        }
      });
    } catch (e) {
      // Una fecha conservada que se mudó de cancha se pisó con una reserva que entró recién (la constraint manda).
      if (isPgError(e, PG.EXCLUSION_VIOLATION)) throw slotTaken();
      throw e;
    }

    if (movesDates) await this.materialize(savedId, now);
    return { recurringBooking: await this.recurring.one(club, savedId, now), cancelledCount };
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
