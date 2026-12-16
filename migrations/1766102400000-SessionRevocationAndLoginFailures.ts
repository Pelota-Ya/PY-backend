import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Sesiones cerradas con logout (hasta que vencen solas) e intentos de login fallidos por email. */
export class SessionRevocationAndLoginFailures1766102400000 implements MigrationInterface {
  name = 'SessionRevocationAndLoginFailures1766102400000';

  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE revoked_sessions (id uuid PRIMARY KEY, expires_at timestamptz NOT NULL)`);
    await q.query(`
      CREATE TABLE login_failures (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email varchar NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX login_failures_email_idx ON login_failures (email, created_at)`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE login_failures`);
    await q.query(`DROP TABLE revoked_sessions`);
  }
}
