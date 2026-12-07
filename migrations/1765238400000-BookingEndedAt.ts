import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Hora en que el encargado tocó "Terminó" (la cancha quedó libre). Informativa: no cambia starts_at/ends_at. */
export class BookingEndedAt1765238400000 implements MigrationInterface {
  name = 'BookingEndedAt1765238400000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings ADD COLUMN ended_at timestamptz NULL`);
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings DROP COLUMN ended_at`);
  }
}
