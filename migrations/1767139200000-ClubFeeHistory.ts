import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Se cobra la cuota más alta del mes: cada vez que cambia una cancha o un precio se guarda la cuota que regía.
 * Y el equipo puede ajustar a mano el monto de un mes (uno por club y mes, también para un club sin fecha todavía).
 */
export class ClubFeeHistory1767139200000 implements MigrationInterface {
  name = 'ClubFeeHistory1767139200000';

  async up(q: QueryRunner) {
    await q.query(`
      CREATE TABLE club_fee_history (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        fee jsonb NOT NULL,
        until timestamptz NOT NULL
      )`);
    await q.query(`CREATE INDEX club_fee_history_club_until_idx ON club_fee_history (club_id, until)`);
    await q.query(`
      CREATE TABLE club_fee_adjustments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        period_from date NULL,
        amount integer NOT NULL CHECK (amount > 0),
        reason text NOT NULL,
        created_by_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT club_fee_adjustments_club_period_unique UNIQUE NULLS NOT DISTINCT (club_id, period_from)
      )`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE club_fee_adjustments`);
    await q.query(`DROP TABLE club_fee_history`);
  }
}
