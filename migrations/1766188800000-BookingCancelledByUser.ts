import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Qué encargado canceló, rechazó o desbloqueó un turno desde el panel (`cancelled_by` solo dice "el club").
 * Las cancelaciones anteriores quedan sin nombre: nunca se guardó. Si se borra el usuario, queda el cuándo sin el quién.
 */
export class BookingCancelledByUser1766188800000 implements MigrationInterface {
  name = 'BookingCancelledByUser1766188800000';

  async up(q: QueryRunner) {
    await q.query(
      `ALTER TABLE bookings ADD COLUMN cancelled_by_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL`,
    );
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings DROP COLUMN cancelled_by_user_id`);
  }
}
