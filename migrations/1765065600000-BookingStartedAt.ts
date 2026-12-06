import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Hora real en que empezó el turno (el encargado toca "Empezó"). Informativa: no cambia starts_at/ends_at. */
export class BookingStartedAt1765065600000 implements MigrationInterface {
  name = 'BookingStartedAt1765065600000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings ADD COLUMN started_at timestamptz NULL`);
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings DROP COLUMN started_at`);
  }
}
