import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Club } from '@/clubs/club.entity';
import { ClubMember } from '@/clubs/club-member.entity';
import { ClubImagesService } from '@/club-images/club-images.service';
import { notFound } from '@/common/api-error';
import { groupSchedule } from '@/courts/core/schedule';
import { Court } from '@/courts/court.entity';
import type { ClubListDto } from './admin-clubs.dto';

const PAGE_SIZE = 20;

/**
 * Un renglón por club con su uso. Única definición de "en riesgo": club piloto o activo con 7 días calendario o más
 * (en su hora, desde el alta si nunca entró) sin que nadie use el panel: volvió al WhatsApp. Las reservas se cuentan por cuándo se juegan.
 */
const SUMMARY = `
  SELECT c.id, c.name, c.slug, c.city, c.lifecycle, c.created_at AS "createdAt",
    NULL AS plan,
    coalesce(ct.sports, '{}') AS sports, ct.courts AS "courtsCount",
    b.last7 AS "bookingsLast7d", b.prev7 AS "bookingsPrev7d", b.web30, b.all30,
    coalesce(round(100.0 * b.web30 / nullif(b.all30, 0)), 0)::int AS "onlineShare30d",
    m.last AS "lastPanelActivityAt",
    EXISTS (
      SELECT 1 FROM club_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.club_id = c.id AND cm.role = 'owner' AND u.password_hash IS NULL
    ) AS "ownerWithoutPassword",
    (c.lifecycle IN ('pilot','active') AND (now() AT TIME ZONE c.timezone)::date - (coalesce(m.last, c.created_at) AT TIME ZONE c.timezone)::date >= 7) AS "atRisk"
  FROM clubs c
  CROSS JOIN LATERAL (
    SELECT array_agg(DISTINCT sport_code) AS sports, count(*)::int AS courts FROM courts WHERE club_id = c.id AND active
  ) ct
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE starts_at >= now() - interval '7 days')::int AS last7,
           count(*) FILTER (WHERE starts_at < now() - interval '7 days' AND starts_at >= now() - interval '14 days')::int AS prev7,
           count(*) FILTER (WHERE source = 'web')::int AS web30, count(*)::int AS all30
    FROM bookings
    WHERE club_id = c.id AND kind = 'booking' AND status NOT IN ('cancelled','pending_approval')
      AND starts_at >= now() - interval '30 days' AND starts_at < now()
  ) b
  CROSS JOIN LATERAL (SELECT max(last_active_at) AS last FROM club_members WHERE club_id = c.id) m`;

interface SummaryRow {
  id: string;
  bookingsPrev7d: number;
  web30: number;
  all30: number;
  total?: number;
}

interface OverviewRow {
  activeClubs: number;
  pilotClubs: number;
  atRiskClubs: number;
  bookingsLast7d: number;
  bookingsPrev7d: number;
  onlineShare30d: number;
}

/** Saca las columnas que solo sirven para calcular totales. */
const toSummary = ({ bookingsPrev7d: _p, web30: _w, all30: _a, total: _t, ...club }: SummaryRow) => club;

@Injectable()
export class AdminClubsQueries {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly clubImages: ClubImagesService,
  ) {}

  async list(f: ClubListDto) {
    const search = f.q?.trim() ? `%${f.q.trim().replace(/[\\%_]/g, '\\$&')}%` : null;
    const rows: SummaryRow[] = await this.ds.query(
      `SELECT *, count(*) OVER ()::int AS total FROM (${SUMMARY}) s
       WHERE ($1::text IS NULL OR unaccent(name) ILIKE unaccent($1) OR slug ILIKE unaccent($1)
              OR unaccent(city) ILIKE unaccent($1))
         AND ($2::text IS NULL OR lifecycle = $2) AND (NOT $3::boolean OR "atRisk")
       ORDER BY name, id LIMIT ${PAGE_SIZE} OFFSET $4`,
      [search, f.lifecycle ?? null, f.atRisk === 'true', (f.page - 1) * PAGE_SIZE],
    );
    return { items: rows.map(toSummary), total: rows[0]?.total ?? 0, page: f.page, pageSize: PAGE_SIZE };
  }

  async detail(id: string) {
    const [row]: SummaryRow[] = await this.ds.query(`SELECT * FROM (${SUMMARY}) s WHERE id = $1`, [id]);
    if (!row) throw notFound('No encontramos ese club.');
    const [club, members, courts, images] = await Promise.all([
      this.ds.getRepository(Club).createQueryBuilder('c').addSelect('c.notes').where({ id }).getOneOrFail(),
      this.ds
        .getRepository(ClubMember)
        .find({ where: { clubId: id }, relations: { user: true }, order: { createdAt: 'ASC' } }),
      this.ds
        .getRepository(Court)
        .find({ where: { clubId: id }, relations: { priceRules: true }, order: { sortOrder: 'ASC', name: 'ASC' } }),
      this.clubImages.view(id),
    ]);
    const owners = members.filter((m) => m.role === 'owner');
    const withoutPassword = await this.usersWithoutPassword(owners.map((m) => m.userId));
    const active = courts.filter((c) => c.active);
    return {
      ...toSummary(row),
      address: club.address,
      province: club.province,
      phone: club.phone,
      timezone: club.timezone,
      cancellationHours: club.cancellationHours,
      notes: club.notes,
      owners: owners.map(({ user: u }) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        phone: u.phone,
        hasPassword: !withoutPassword.has(u.id),
      })),
      courts: courts.map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        sportCode: c.sportCode,
        slotMinutes: c.slotMinutes,
        active: c.active,
        schedule: groupSchedule(c.priceRules),
      })),
      // Lo que el club subi�, tal como lo ve el jugador: para revisarlo desde la ficha.
      images,
      onboarding: [
        { key: 'club_data', label: 'Datos del club', done: true },
        { key: 'owner_user', label: 'Usuario del dueño', done: owners.length > 0 },
        {
          key: 'owner_password',
          label: 'El dueño eligió su contraseña',
          done: owners.length > 0 && withoutPassword.size === 0,
        },
        {
          key: 'courts',
          label: 'Canchas, horarios y precios',
          done: active.length > 0 && active.every((c) => c.priceRules.length > 0),
        },
        { key: 'panel_used', label: 'El club entró a su panel', done: members.some((m) => m.lastActiveAt !== null) },
        {
          key: 'first_booking',
          label: 'Link en WhatsApp y primera reserva online',
          done: await this.hasWebBooking(id),
        },
      ],
    };
  }

  private async hasWebBooking(clubId: string): Promise<boolean> {
    const [r] = await this.ds.query<{ yes: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM bookings WHERE club_id = $1 AND source = 'web') AS yes`,
      [clubId],
    );
    return r.yes;
  }

  async overview() {
    const [r] = await this.ds.query<OverviewRow[]>(`
      SELECT count(*) FILTER (WHERE lifecycle = 'active')::int AS "activeClubs",
             count(*) FILTER (WHERE lifecycle = 'pilot')::int AS "pilotClubs",
             count(*) FILTER (WHERE "atRisk")::int AS "atRiskClubs",
             coalesce(sum("bookingsLast7d"), 0)::int AS "bookingsLast7d",
             coalesce(sum("bookingsPrev7d"), 0)::int AS "bookingsPrev7d",
             coalesce(round(100.0 * sum(web30) / nullif(sum(all30), 0)), 0)::int AS "onlineShare30d"
      FROM (${SUMMARY}) s`);
    return r;
  }

  async systemChecks() {
    const started = Date.now();
    const [r] = await this.ds.query<{ pending: number }[]>(
      `SELECT count(*)::int AS pending FROM recurring_conflicts WHERE NOT resolved AND starts_at > now()`,
    );
    const ms = Date.now() - started;
    const checkedAt = new Date().toISOString();
    return [
      {
        key: 'db',
        label: 'API y base de datos',
        status: ms < 1000 ? 'ok' : 'warning',
        detail: `La base responde en ${ms} ms`,
        checkedAt,
      },
      {
        key: 'recurring',
        label: 'Turnos fijos',
        status: r.pending ? 'warning' : 'ok',
        detail: !r.pending
          ? 'Sin fechas en conflicto'
          : r.pending === 1
            ? '1 fecha choca con otro turno'
            : `${r.pending} fechas chocan con otro turno`,
        checkedAt,
      },
    ];
  }

  /** La contraseña nunca sale de la base: solo si existe. */
  private async usersWithoutPassword(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.ds.query<{ id: string }[]>(
      `SELECT id FROM users WHERE id = ANY($1) AND password_hash IS NULL`,
      [ids],
    );
    return new Set(rows.map((r) => r.id));
  }
}
