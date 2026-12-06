import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Cada club decide si el jugador elige la cancha al reservar por la web (por defecto, se asigna sola). */
export class PlayersChooseCourt1764892800000 implements MigrationInterface {
  name = 'PlayersChooseCourt1764892800000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE clubs ADD COLUMN players_choose_court boolean NOT NULL DEFAULT false`);
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE clubs DROP COLUMN players_choose_court`);
  }
}
