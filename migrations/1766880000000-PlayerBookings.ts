import type { MigrationInterface, QueryRunner } from 'typeorm';

/** "Mis turnos": la reserva web recuerda qué cuenta de jugador la hizo. El índice arranca vacío: no hace falta CONCURRENTLY. */
export class PlayerBookings1766880000000 implements MigrationInterface {
  name = 'PlayerBookings1766880000000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings ADD COLUMN player_id uuid REFERENCES players(id) ON DELETE SET NULL`);
    await q.query(`CREATE INDEX bookings_player_idx ON bookings (player_id, starts_at) WHERE player_id IS NOT NULL`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP INDEX bookings_player_idx`);
    await q.query(`ALTER TABLE bookings DROP COLUMN player_id`);
  }
}
