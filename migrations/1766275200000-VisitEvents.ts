import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Métricas del embudo: qué hizo cada visita anónima en el link del club. Guarda el día y no la hora, a propósito:
 * con la hora exacta sería fácil cruzar un recorrido con la reserva (nombre y teléfono) de ese momento.
 * No es anonimato absoluto: con acceso directo a la base, el orden de guardado todavía da pistas.
 */
export class VisitEvents1766275200000 implements MigrationInterface {
  name = 'VisitEvents1766275200000';

  async up(q: QueryRunner) {
    await q.query(`
      CREATE TABLE visit_events (
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        visit_id uuid NOT NULL,
        seq smallint NOT NULL,
        day date NOT NULL,
        device varchar NOT NULL,
        name varchar NOT NULL,
        detail varchar NULL,
        elapsed_seconds integer NOT NULL,
        PRIMARY KEY (club_id, visit_id, seq)
      )`);
    await q.query(`CREATE INDEX visit_events_club_day_idx ON visit_events (club_id, day)`);
    await q.query(`CREATE INDEX visit_events_day_idx ON visit_events (day)`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE visit_events`);
  }
}
