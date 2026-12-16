import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Quién cambió un turno de día, hora o cancha, y cuándo (el último cambio). Lo completan "Cambiar día, hora o cancha"
 * y "Cambiar solo esta fecha" de un turno fijo. Si se borra el usuario, queda el cuándo sin el quién.
 */
export class BookingMovedBy1765929600000 implements MigrationInterface {
  name = 'BookingMovedBy1765929600000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings ADD COLUMN moved_at timestamptz NULL`);
    await q.query(`ALTER TABLE bookings ADD COLUMN moved_by_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL`);
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings DROP COLUMN moved_by_user_id`);
    await q.query(`ALTER TABLE bookings DROP COLUMN moved_at`);
  }
}
