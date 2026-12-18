import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cobro de cada turno: pagos anotados por el club (un turno puede tener varios) y cuántos juegan.
 * El estado (sin pagar / parte / pagado) se calcula, no se guarda. Un pago mal cargado se anula, nunca se borra.
 * `clubs.payments_since`: los turnos de antes no figuran como deuda (nadie los anotó porque no se podía).
 */
export class TurnPayments1766448000000 implements MigrationInterface {
  name = 'TurnPayments1766448000000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE clubs ADD COLUMN payments_since timestamptz NOT NULL DEFAULT now()`);
    await q.query(`ALTER TABLE bookings ADD COLUMN players integer NULL CHECK (players BETWEEN 1 AND 50)`);
    await q.query(`
      CREATE TABLE payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
        amount integer NOT NULL CHECK (amount > 0),
        method varchar NOT NULL CHECK (method IN ('cash', 'transfer')),
        players integer NOT NULL CHECK (players BETWEEN 1 AND 50),
        created_by_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        voided_at timestamptz NULL,
        voided_by_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL
      )`);
    await q.query(`CREATE INDEX payments_booking_idx ON payments (booking_id)`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE payments`);
    await q.query(`ALTER TABLE bookings DROP COLUMN players`);
    await q.query(`ALTER TABLE clubs DROP COLUMN payments_since`);
  }
}
