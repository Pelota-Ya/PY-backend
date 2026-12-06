import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * El jugador que reserva por la web puede pedir ese horario todas las semanas: el pedido vive en la reserva y el club
 * lo aprueba (se crea el turno fijo) o no desde el panel.
 */
export class RecurringRequest1764979200000 implements MigrationInterface {
  name = 'RecurringRequest1764979200000';

  async up(q: QueryRunner) {
    await q.query(
      `ALTER TABLE bookings ADD COLUMN recurring_request varchar NULL
        CHECK (recurring_request IN ('pending','approved','rejected'))`,
    );
    // Los pedidos pendientes de un club (sección "Pedidos" del panel). Hoy no hay ninguno: no hace falta CONCURRENTLY.
    await q.query(
      `CREATE INDEX bookings_recurring_request_pending_idx ON bookings (club_id, starts_at) WHERE recurring_request = 'pending'`,
    );
  }

  async down(q: QueryRunner) {
    await q.query(`DROP INDEX IF EXISTS bookings_recurring_request_pending_idx`);
    await q.query(`ALTER TABLE bookings DROP COLUMN IF EXISTS recurring_request`);
  }
}
