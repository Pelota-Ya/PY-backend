import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { type Actor, audit } from '@/admin/admin-audit.entity';
import { instantToLocalDate } from '@/availability/core/local-time';
import { Club } from '@/clubs/club.entity';
import { env } from '@/config/env';
import { ApiError, notFound } from '@/common/api-error';
import { previousMonth } from '@/stats/core/months';
import { addLocalMonths, billingStatus, nextPeriod, type BillingStatus } from './core/billing';
import { clubFee, type ClubFee, type FeeCourt } from './core/fee';
import { ClubPayment, type PaymentMethod } from './club-payment.entity';

export interface NewPayment {
  amount: number;
  method: PaymentMethod;
  paidOn: string;
  note?: string;
}

const bad = (code: string, message: string) => new ApiError(HttpStatus.BAD_REQUEST, code, message);

/** Prueba gratis y pagos de cada club. Lo que cambia lo hace el equipo desde el admin, auditado en la misma transacción. */
@Injectable()
export class BillingService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async status(clubId: string, now = new Date()): Promise<BillingStatus & { trialEndsOn: string | null }> {
    const club = await this.club(this.ds.manager, clubId);
    const payments = await this.ds.manager.find(ClubPayment, { where: { clubId, voidedAt: IsNull() } });
    return { trialEndsOn: club.trialEndsOn, ...billingStatus(club.trialEndsOn, payments, today(club, now)) };
  }

  /** Todos los clubes con su estado, su cuota y lo que ya pagaron, los que vencen antes primero. */
  async overview(now = new Date()) {
    const [fees, clubs, payments] = await Promise.all([
      this.fees(),
      this.ds.manager.find(Club, { order: { name: 'ASC' } }),
      this.ds.manager.find(ClubPayment, { where: { voidedAt: IsNull() } }),
    ]);
    return clubs
      .map((c) => {
        const own = payments.filter((p) => p.clubId === c.id);
        const t = today(c, now);
        return {
          id: c.id,
          name: c.name,
          slug: c.slug,
          lifecycle: c.lifecycle,
          trialEndsOn: c.trialEndsOn,
          ...billingStatus(c.trialEndsOn, own, t),
          fee: fees.get(c.id) ?? clubFee([]),
          paid: paidSummary(own, t),
        };
      })
      .sort((a, b) => (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999'));
  }

  /** La cuota de cada club con los precios que tiene cargados hoy. Un club sin canchas activas no está en el mapa. */
  async fees(): Promise<Map<string, ClubFee>> {
    const rows: (FeeCourt & { clubId: string })[] = await this.ds.query(
      `SELECT c.club_id AS "clubId", c.name, c.sport_code AS "sportCode", max(r.price)::int AS "topPrice"
       FROM courts c LEFT JOIN price_rules r ON r.court_id = c.id
       WHERE c.active
       GROUP BY c.id
       ORDER BY c.sort_order, c.name, c.id`,
    );
    const byClub = new Map<string, FeeCourt[]>();
    for (const { clubId, ...court } of rows) byClub.set(clubId, [...(byClub.get(clubId) ?? []), court]);
    return new Map([...byClub].map(([clubId, courts]) => [clubId, clubFee(courts)]));
  }

  /** Estado y todos los pagos de un club, para la ficha del admin. */
  async detail(clubId: string, now = new Date()) {
    return { ...(await this.status(clubId, now)), payments: await this.payments(clubId) };
  }

  /** "Mi plan" del panel: lo que ve el dueño. Sin notas internas ni pagos anulados. */
  async forClub(clubId: string, now = new Date()) {
    const e = env();
    const payments = await this.ds.manager.find(ClubPayment, {
      where: { clubId, voidedAt: IsNull() },
      order: { periodFrom: 'DESC' },
      take: 12,
    });
    return {
      ...(await this.status(clubId, now)),
      price: e.BILLING_PRICE ?? null,
      howToPay: {
        alias: e.BILLING_ALIAS ?? null,
        cbu: e.BILLING_CBU ?? null,
        holder: e.BILLING_HOLDER ?? null,
        mpLink: e.BILLING_MP_LINK ?? null,
        whatsapp: e.BILLING_WHATSAPP ?? null,
      },
      payments: payments.map(({ id, amount, method, paidOn, periodFrom, periodTo }) => ({
        id,
        amount,
        method,
        paidOn,
        periodFrom,
        periodTo,
      })),
    };
  }

  /** Todos los pagos, también los anulados, del más nuevo al más viejo. */
  payments(clubId: string, take?: number): Promise<ClubPayment[]> {
    return this.ds.manager.find(ClubPayment, {
      where: { clubId },
      order: { periodFrom: 'DESC', createdAt: 'DESC' },
      take,
    });
  }

  async setTrial(clubId: string, trialEndsOn: string | null, reason: string, actor: Actor, now = new Date()) {
    await this.ds.transaction(async (em) => {
      const club = await this.club(em, clubId, true);
      // Una prueba de años es un error de tipeo (o un club gratis para siempre): se frena a un año para cada lado.
      const t = today(club, now);
      if (trialEndsOn && (trialEndsOn < addLocalMonths(t, -12) || trialEndsOn > addLocalMonths(t, 12))) {
        throw bad(
          'TRIAL_OUT_OF_RANGE',
          'La prueba gratis tiene que terminar dentro del año, para atrás o para adelante.',
        );
      }
      await em.update(Club, { id: clubId }, { trialEndsOn });
      const detail = { before: club.trialEndsOn, after: trialEndsOn };
      await audit(em, actor, { action: 'trial_set', clubId, reason, detail });
    });
  }

  async registerPayment(clubId: string, dto: NewPayment, actor: Actor, now = new Date()): Promise<ClubPayment> {
    return this.ds.transaction(async (em) => {
      // El lock del club ordena dos pagos cargados a la vez: si no, los dos tomarían el mismo mes.
      const club = await this.club(em, clubId, true);
      const t = today(club, now);
      if (dto.paidOn > t) throw bad('PAID_ON_FUTURE', 'La fecha del pago no puede ser posterior a hoy.');
      if (dto.paidOn < addLocalMonths(t, -12))
        throw bad('PAID_ON_TOO_OLD', 'La fecha del pago es de hace más de un año.');
      const all = await em.find(ClubPayment, { where: { clubId } });
      const period = nextPeriod(
        club.trialEndsOn,
        all.filter((p) => !p.voidedAt),
        dto.paidOn,
        all.filter((p) => p.voidedAt),
      );
      const payment = await em.save(
        em.create(ClubPayment, { clubId, ...dto, note: dto.note ?? null, ...period, createdByUserId: actor.userId }),
      );
      await audit(em, actor, {
        action: 'payment_registered',
        clubId,
        detail: { paymentId: payment.id, ...dto, ...period },
      });
      return payment;
    });
  }

  async voidPayment(clubId: string, paymentId: string, reason: string, actor: Actor, now = new Date()): Promise<void> {
    await this.ds.transaction(async (em) => {
      await this.club(em, clubId, true);
      const payment = await em.findOneBy(ClubPayment, { id: paymentId, clubId });
      if (!payment) throw notFound('No encontramos ese pago.');
      if (payment.voidedAt) throw bad('PAYMENT_ALREADY_VOIDED', 'Ese pago ya estaba anulado.');
      await em.update(ClubPayment, { id: paymentId }, { voidedAt: now, voidReason: reason });
      const detail = { paymentId, amount: payment.amount, periodFrom: payment.periodFrom, periodTo: payment.periodTo };
      await audit(em, actor, { action: 'payment_voided', clubId, reason, detail });
    });
  }

  private async club(em: EntityManager, id: string, lock = false): Promise<Club> {
    const club = await em.findOne(Club, {
      where: { id },
      ...(lock && { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!club) throw notFound('No encontramos ese club.');
    return club;
  }
}

const today = (club: Club, now: Date) => instantToLocalDate(now, club.timezone);

/** Lo que nos pagó un club, por la fecha en que pagó (no por el mes que cubre). */
function paidSummary(payments: ClubPayment[], today: string) {
  const month = today.slice(0, 7);
  const sum = (of: ClubPayment[]) => of.reduce((acc, p) => acc + p.amount, 0);
  return {
    thisMonth: sum(payments.filter((p) => p.paidOn.startsWith(month))),
    lastMonth: sum(payments.filter((p) => p.paidOn.startsWith(previousMonth(month)))),
    total: sum(payments),
  };
}
