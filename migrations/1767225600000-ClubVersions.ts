import type { MigrationInterface, QueryRunner } from 'typeorm';

const TABLES = [
  'clubs',
  'bookings',
  'payments',
  'customers',
  'courts',
  'price_rules',
  'recurring_bookings',
  'recurring_conflicts',
  'notification_dismissals',
];

/**
 * Un número por club que cambia cada vez que cambia algo de lo que muestra el panel: el panel pregunta solo por ese
 * número cada 30 s y pide los datos completos cuando cambió. Lo mantienen triggers porque esos datos se escriben por
 * muchos caminos (la web, el panel, los jobs, el admin) y el que se olvide dejaría la agenda vieja en pantalla.
 *
 * La versión es el id de la transacción: solo sirve para comparar si es la misma, no cuál es más nueva.
 *
 * Los triggers corren al confirmar la transacción (DEFERRED): así la fila del club queda tomada un instante y dos
 * reservas a la vez no se traban entre sí. Ojo en migraciones: si una actualiza filas de estas tablas y después hace
 * ALTER TABLE, antes del ALTER va `SET CONSTRAINTS ALL IMMEDIATE`.
 */
export class ClubVersions1767225600000 implements MigrationInterface {
  name = 'ClubVersions1767225600000';

  async up(q: QueryRunner) {
    await q.query(`
      CREATE TABLE club_versions (
        club_id uuid PRIMARY KEY REFERENCES clubs(id) ON DELETE CASCADE,
        version xid8 NOT NULL
      )`);
    await q.query(`INSERT INTO club_versions SELECT id, pg_current_xact_id() FROM clubs`);
    // El SELECT sobre clubs: al borrar un club, sus filas se borran en cascada y ya no hay a quién anotarle la versión.
    await q.query(`
      CREATE FUNCTION bump_club_version() RETURNS trigger AS $$
      DECLARE
        changed jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
        cid uuid;
      BEGIN
        CASE TG_TABLE_NAME
          WHEN 'clubs' THEN cid := changed->>'id';
          WHEN 'payments' THEN SELECT club_id INTO cid FROM bookings WHERE id = (changed->>'booking_id')::uuid;
          WHEN 'price_rules' THEN SELECT club_id INTO cid FROM courts WHERE id = (changed->>'court_id')::uuid;
          WHEN 'notification_dismissals' THEN
            SELECT club_id INTO cid FROM club_members WHERE id = (changed->>'member_id')::uuid;
          ELSE cid := changed->>'club_id';
        END CASE;
        INSERT INTO club_versions AS v SELECT id, pg_current_xact_id() FROM clubs WHERE id = cid
        ON CONFLICT (club_id) DO UPDATE SET version = excluded.version WHERE v.version <> excluded.version;
        RETURN NULL;
      END
      $$ LANGUAGE plpgsql`);
    for (const table of TABLES) {
      await q.query(`
        CREATE CONSTRAINT TRIGGER ${table}_bump_club_version
        AFTER INSERT OR UPDATE OR DELETE ON ${table}
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION bump_club_version()`);
    }
  }

  async down(q: QueryRunner) {
    for (const table of TABLES) await q.query(`DROP TRIGGER IF EXISTS ${table}_bump_club_version ON ${table}`);
    await q.query(`DROP FUNCTION IF EXISTS bump_club_version()`);
    await q.query(`DROP TABLE IF EXISTS club_versions`);
  }
}
