import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Cómo empieza el contador en cada cancha: solo, a la hora del turno, o a mano con "Empezó" (como hasta ahora). */
export class CourtAutoStart1766534400000 implements MigrationInterface {
  name = 'CourtAutoStart1766534400000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE courts ADD COLUMN auto_start boolean NOT NULL DEFAULT false`);
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE courts DROP COLUMN auto_start`);
  }
}
