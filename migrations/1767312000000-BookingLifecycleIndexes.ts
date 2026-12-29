import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Índices para el job de estados de reservas (BookingLifecycleService, cada 15 minutos). Son parciales con el mismo
 * filtro de cada consulta: solo guardan los turnos por terminar y los pendientes, así que no crecen con el historial.
 */
export class BookingLifecycleIndexes1767312000000 implements MigrationInterface {
  name = 'BookingLifecycleIndexes1767312000000';

  /** CREATE INDEX CONCURRENTLY no puede correr dentro de una transacción. */
  transaction = false;

  async up(q: QueryRunner) {
    // Sin transacción, un intento cortado deja índices a medias (inválidos): se borran para poder reintentar.
    await q.query(`DROP INDEX CONCURRENTLY IF EXISTS bookings_confirmed_ends_idx`);
    await q.query(`DROP INDEX CONCURRENTLY IF EXISTS bookings_pending_starts_idx`);
    await q.query(
      `CREATE INDEX CONCURRENTLY bookings_confirmed_ends_idx ON bookings (ends_at) WHERE status = 'confirmed' AND kind = 'booking'`,
    );
    await q.query(
      `CREATE INDEX CONCURRENTLY bookings_pending_starts_idx ON bookings (starts_at) WHERE status = 'pending_approval'`,
    );
  }

  async down(q: QueryRunner) {
    // Sin CONCURRENTLY: al revertir, TypeORM abre siempre una transacción aunque la migración diga `transaction = false`.
    await q.query(`DROP INDEX IF EXISTS bookings_pending_starts_idx`);
    await q.query(`DROP INDEX IF EXISTS bookings_confirmed_ends_idx`);
  }
}
