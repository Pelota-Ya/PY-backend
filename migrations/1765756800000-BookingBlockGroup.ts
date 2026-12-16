import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * "Bloquear varios": los bloqueos cargados juntos (varias canchas, varios días) comparten `block_group_id` para
 * quitarlos todos de una vez. Solo los bloqueos lo tienen.
 */
export class BookingBlockGroup1765756800000 implements MigrationInterface {
  name = 'BookingBlockGroup1765756800000';

  async up(q: QueryRunner) {
    await q.query(`
      ALTER TABLE bookings
        ADD COLUMN block_group_id uuid NULL,
        ADD CONSTRAINT bookings_block_group_only_blocks CHECK (block_group_id IS NULL OR kind = 'block')`);
    await q.query(
      `CREATE INDEX bookings_block_group ON bookings (club_id, block_group_id) WHERE block_group_id IS NOT NULL`,
    );
  }

  async down(q: QueryRunner) {
    await q.query(`DROP INDEX IF EXISTS bookings_block_group`);
    await q.query(`
      ALTER TABLE bookings
        DROP CONSTRAINT bookings_block_group_only_blocks,
        DROP COLUMN block_group_id`);
  }
}
