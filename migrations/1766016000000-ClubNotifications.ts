import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Campana del panel. Las notificaciones se calculan al leer (NotificationsService): acá solo se guarda lo de cada
 * persona. `notifications_seen_at` arranca en la hora del deploy, para que nadie empiece con la campana llena.
 */
export class ClubNotifications1766016000000 implements MigrationInterface {
  name = 'ClubNotifications1766016000000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE club_members ADD COLUMN notifications_seen_at timestamptz NOT NULL DEFAULT now()`);
    await q.query(`ALTER TABLE club_members ADD COLUMN notifications_cleared_at timestamptz NULL`);
    await q.query(`
      CREATE TABLE notification_dismissals (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        member_id uuid NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
        key varchar NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT notification_dismissals_member_key_uq UNIQUE (member_id, key)
      )`);
    await q.query(
      `CREATE INDEX bookings_club_cancelled_idx ON bookings (club_id, cancelled_at) WHERE cancelled_at IS NOT NULL`,
    );
  }

  async down(q: QueryRunner) {
    await q.query(`DROP INDEX bookings_club_cancelled_idx`);
    await q.query(`DROP TABLE notification_dismissals`);
    await q.query(`ALTER TABLE club_members DROP COLUMN notifications_cleared_at`);
    await q.query(`ALTER TABLE club_members DROP COLUMN notifications_seen_at`);
  }
}
