import type { MigrationInterface, QueryRunner } from 'typeorm';

/** El dueño elige qué encargados ven el Resumen (ingresos y métricas). Arranca en no: hasta hoy era solo del dueño. */
export class MemberStatsAccess1765497600000 implements MigrationInterface {
  name = 'MemberStatsAccess1765497600000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE club_members ADD COLUMN can_see_stats boolean NOT NULL DEFAULT false`);
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE club_members DROP COLUMN can_see_stats`);
  }
}
