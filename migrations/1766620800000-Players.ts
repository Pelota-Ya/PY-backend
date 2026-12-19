import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Cuentas de jugador (opcionales): con Google o con email y contraseña. Aparte de `users`, que son los de los clubes. */
export class Players1766620800000 implements MigrationInterface {
  name = 'Players1766620800000';

  async up(q: QueryRunner) {
    await q.query(`
      CREATE TABLE players (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        email varchar NOT NULL UNIQUE CHECK (email = lower(email)),
        name varchar NOT NULL,
        phone_e164 varchar,
        google_sub varchar UNIQUE,
        password_hash varchar,
        session_version int NOT NULL DEFAULT 0
      )`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE players`);
  }
}
