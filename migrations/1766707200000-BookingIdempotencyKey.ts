import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Clave que manda el panel con cada alta manual: si el pedido llega dos veces (el panel cortó a los 10 s y el encargado
 * tocó "Guardar" de nuevo), la API devuelve la reserva que ya creó en vez de una nueva. Única por club.
 * Índice común (no CONCURRENTLY): la columna nace vacía y el índice parcial no tiene filas que recorrer.
 */
export class BookingIdempotencyKey1766707200000 implements MigrationInterface {
  name = 'BookingIdempotencyKey1766707200000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings ADD COLUMN idempotency_key uuid`);
    await q.query(
      `CREATE UNIQUE INDEX bookings_club_idempotency_uq ON bookings (club_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
    );
  }

  async down(q: QueryRunner) {
    await q.query(`DROP INDEX IF EXISTS bookings_club_idempotency_uq`);
    await q.query(`ALTER TABLE bookings DROP COLUMN idempotency_key`);
  }
}
