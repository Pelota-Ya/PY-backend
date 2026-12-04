import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Búsqueda de clubes en el admin sin importar tildes ni eñes ("pigue" encuentra Pigüé). */
export class Unaccent1764806400000 implements MigrationInterface {
  name = 'Unaccent1764806400000';

  async up(q: QueryRunner) {
    await q.query(`CREATE EXTENSION IF NOT EXISTS unaccent`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP EXTENSION IF EXISTS unaccent`);
  }
}
