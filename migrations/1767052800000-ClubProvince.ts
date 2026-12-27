import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Provincia del club (código ISO 3166-2:AR sin "AR-"), para filtrar los clubes en la landing.
 * Queda nullable: los clubes que ya existen la cargan desde el admin al editar sus datos.
 */
export class ClubProvince1767052800000 implements MigrationInterface {
  name = 'ClubProvince1767052800000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE clubs ADD COLUMN province varchar NULL CHECK (province ~ '^[A-HJ-NP-Z]$')`);
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE clubs DROP COLUMN province`);
  }
}
