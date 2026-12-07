import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 2FA del admin (TOTP) y "cerrar todas las sesiones". */
export class AdminTotp1765152000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      ALTER TABLE users
        ADD COLUMN totp_secret text NULL,
        ADD COLUMN totp_enabled_at timestamptz NULL,
        ADD COLUMN totp_last_step bigint NULL,
        ADD COLUMN totp_backup_codes text[] NOT NULL DEFAULT '{}',
        ADD COLUMN session_version integer NOT NULL DEFAULT 0`);
    // El freno de 10 códigos mal en 15 min cuenta en la auditoría por persona.
    await q.query(
      `CREATE INDEX admin_audit_log_failed_2fa ON admin_audit_log (actor_user_id, created_at) WHERE action = 'two_factor_failed'`,
    );
  }

  async down(q: QueryRunner) {
    await q.query(`DROP INDEX IF EXISTS admin_audit_log_failed_2fa`);
    await q.query(`
      ALTER TABLE users
        DROP COLUMN session_version,
        DROP COLUMN totp_backup_codes,
        DROP COLUMN totp_last_step,
        DROP COLUMN totp_enabled_at,
        DROP COLUMN totp_secret`);
  }
}
