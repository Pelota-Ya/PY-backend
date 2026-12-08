import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Asistencias y "no vino" de turnos borrados (al borrar una cancha), para que no cambie el nivel de confianza. */
export class CustomerOutcomes1765324800000 implements MigrationInterface {
  name = 'CustomerOutcomes1765324800000';

  async up(q: QueryRunner) {
    await q.query(`
      CREATE TABLE customer_outcomes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        club_id uuid NOT NULL,
        customer_id uuid NOT NULL,
        outcome varchar NOT NULL CHECK (outcome IN ('attended', 'no_show')),
        starts_at timestamptz NOT NULL,
        marked_at timestamptz NULL,
        source varchar NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT customer_outcomes_customer_same_club
          FOREIGN KEY (customer_id, club_id) REFERENCES customers (id, club_id) ON DELETE CASCADE
      )`);
    await q.query(`CREATE INDEX customer_outcomes_customer_idx ON customer_outcomes (customer_id)`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE customer_outcomes`);
  }
}
