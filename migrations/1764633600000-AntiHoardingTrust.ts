import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Freno al acaparamiento de turnos (docs/planes/2026-12-01-freno-acaparamiento.md en el workspace):
 * - clubs: topes por nivel de confianza, modo "aprobar números nuevos" y umbral de ráfaga.
 * - customers: marca manual del club (de confianza / bloqueado), quién y cuándo la puso, y desde cuándo cuentan los
 *   strikes.
 * - bookings: estado pending_approval (ocupa la cancha), foto del nivel del cliente, nombre que escribió el jugador,
 *   cuándo se marcó "no vino", motivo de cancelación y quién aprobó.
 */
export class AntiHoardingTrust1764633600000 implements MigrationInterface {
  name = 'AntiHoardingTrust1764633600000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE clubs
        ADD COLUMN max_active_bookings_new int NOT NULL DEFAULT 2 CHECK (max_active_bookings_new >= 1),
        ADD COLUMN max_active_bookings_known int NOT NULL DEFAULT 7 CHECK (max_active_bookings_known >= 1),
        ADD COLUMN require_approval_for_new boolean NOT NULL DEFAULT false,
        ADD COLUMN burst_threshold int NOT NULL DEFAULT 4 CHECK (burst_threshold BETWEEN 2 AND 50),
        ADD COLUMN burst_window_minutes int NOT NULL DEFAULT 30 CHECK (burst_window_minutes BETWEEN 5 AND 240),
        ADD COLUMN burst_ack_at timestamptz NULL`);
    // Un club que ya había subido el tope general no pierde ese margen para sus clientes conocidos.
    await q.query(
      `UPDATE clubs SET max_active_bookings_known = max_active_bookings_per_phone WHERE max_active_bookings_per_phone > 7`,
    );
    await q.query(`ALTER TABLE clubs DROP COLUMN max_active_bookings_per_phone`);

    await q.query(`
      ALTER TABLE customers
        ADD COLUMN trust_override varchar NULL CHECK (trust_override IN ('trusted','blocked')),
        ADD COLUMN strikes_cleared_at timestamptz NULL,
        ADD COLUMN trust_updated_at timestamptz NULL,
        ADD COLUMN trust_updated_by_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL`);

    await q.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_status_check`);
    await q.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_status_check
        CHECK (status IN ('confirmed','pending_approval','cancelled','no_show','completed'))`);
    await q.query(`
      ALTER TABLE bookings
        ADD COLUMN customer_tier varchar NULL CHECK (customer_tier IN ('new','known','trusted')),
        ADD COLUMN submitted_name varchar NULL,
        ADD COLUMN no_show_at timestamptz NULL,
        ADD COLUMN cancel_reason varchar NULL CHECK (cancel_reason IN ('approval_expired')),
        ADD COLUMN approved_at timestamptz NULL,
        ADD COLUMN approved_by_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL`);

    // Una reserva pendiente de aprobación también ocupa la cancha.
    await q.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_no_overlap`);
    await q.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_no_overlap EXCLUDE USING gist (
        court_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
      ) WHERE (status IN ('confirmed','pending_approval'))`);

    // Alerta de ráfaga: reservas web recientes de un club.
    await q.query(`CREATE INDEX bookings_club_web_created_idx ON bookings (club_id, created_at) WHERE source = 'web'`);
    // Historial de un cliente (strikes y turnos jugados).
    await q.query(`CREATE INDEX bookings_customer_status_idx ON bookings (customer_id, status, starts_at)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS bookings_customer_status_idx`);
    await q.query(`DROP INDEX IF EXISTS bookings_club_web_created_idx`);

    // Las pendientes no existen en el esquema anterior: se cancelan (no se borran filas).
    await q.query(
      `UPDATE bookings SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'system' WHERE status = 'pending_approval'`,
    );
    await q.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_no_overlap`);
    await q.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_no_overlap EXCLUDE USING gist (
        court_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
      ) WHERE (status = 'confirmed')`);
    await q.query(`
      ALTER TABLE bookings
        DROP COLUMN approved_by_user_id,
        DROP COLUMN approved_at,
        DROP COLUMN cancel_reason,
        DROP COLUMN no_show_at,
        DROP COLUMN submitted_name,
        DROP COLUMN customer_tier`);
    await q.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_status_check`);
    await q.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_status_check
        CHECK (status IN ('confirmed','cancelled','no_show','completed'))`);

    await q.query(`
      ALTER TABLE customers
        DROP COLUMN trust_updated_by_user_id,
        DROP COLUMN trust_updated_at,
        DROP COLUMN strikes_cleared_at,
        DROP COLUMN trust_override`);

    await q.query(
      `ALTER TABLE clubs ADD COLUMN max_active_bookings_per_phone int NOT NULL DEFAULT 3 CHECK (max_active_bookings_per_phone >= 1)`,
    );
    // Espejo del up: un club que tenía el tope general alto lo recupera.
    await q.query(
      `UPDATE clubs SET max_active_bookings_per_phone = max_active_bookings_known WHERE max_active_bookings_known > 7`,
    );
    await q.query(`
      ALTER TABLE clubs
        DROP COLUMN burst_ack_at,
        DROP COLUMN burst_window_minutes,
        DROP COLUMN burst_threshold,
        DROP COLUMN require_approval_for_new,
        DROP COLUMN max_active_bookings_known,
        DROP COLUMN max_active_bookings_new`);
  }
}
