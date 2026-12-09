import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Alta y gestión de clubes desde pelota-ya-admin:
 * - admin_audit_log: quién del equipo hizo qué, en qué club y por qué. No se borra si se borra el club o el usuario.
 * - clubs.notes: notas internas de la visita. users.phone: celular del dueño.
 * - club_members.last_active_at: último uso del panel (para detectar clubes que lo abandonan).
 */
export class AdminClubs1764720000000 implements MigrationInterface {
  name = 'AdminClubs1764720000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE clubs ADD COLUMN notes text NULL`);
    await q.query(`ALTER TABLE users ADD COLUMN phone varchar NULL CHECK (phone ~ '^\\+[1-9][0-9]{7,14}$')`);
    await q.query(`ALTER TABLE club_members ADD COLUMN last_active_at timestamptz NULL`);
    await q.query(`
      CREATE TABLE admin_audit_log (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        actor_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        club_id uuid NULL REFERENCES clubs(id) ON DELETE SET NULL,
        action varchar NOT NULL,
        reason varchar NULL,
        detail jsonb NOT NULL DEFAULT '{}',
        ip varchar NULL
      )`);
    await q.query(`CREATE INDEX admin_audit_log_created_idx ON admin_audit_log (created_at)`);
    await q.query(`CREATE INDEX admin_audit_log_club_idx ON admin_audit_log (club_id, created_at)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE admin_audit_log`);
    await q.query(`ALTER TABLE club_members DROP COLUMN last_active_at`);
    await q.query(`ALTER TABLE users DROP COLUMN phone`);
    await q.query(`ALTER TABLE clubs DROP COLUMN notes`);
  }
}
