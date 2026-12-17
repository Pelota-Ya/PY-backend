import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cobro a los clubes: fin de la prueba gratis y pagos registrados a mano desde el admin (transferencia o link de MP).
 * Un pago cubre [period_from, period_to); un pago cargado por error se anula (voided_at), nunca se borra.
 */
export class ClubBilling1766361600000 implements MigrationInterface {
  name = 'ClubBilling1766361600000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE clubs ADD COLUMN trial_ends_on date NULL`);
    await q.query(`
      CREATE TABLE club_payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        amount integer NOT NULL CHECK (amount > 0),
        method varchar NOT NULL CHECK (method IN ('transfer', 'mercadopago', 'cash')),
        paid_on date NOT NULL,
        period_from date NOT NULL,
        period_to date NOT NULL,
        note text NULL,
        created_by_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        voided_at timestamptz NULL,
        void_reason text NULL,
        CHECK (period_to > period_from),
        CHECK ((voided_at IS NULL) = (void_reason IS NULL))
      )`);
    await q.query(`CREATE INDEX club_payments_club_period_idx ON club_payments (club_id, period_to)`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE club_payments`);
    await q.query(`ALTER TABLE clubs DROP COLUMN trial_ends_on`);
  }
}
