import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Link para que el dueño elija su contraseña: un usuario puede existir sin contraseña (no entra hasta usar el link),
 * y guarda el hash del único link vivo con su vencimiento.
 */
export class OwnerPasswordLink1765411200000 implements MigrationInterface {
  name = 'OwnerPasswordLink1765411200000';

  async up(q: QueryRunner) {
    await q.query(`
      ALTER TABLE users
        ALTER COLUMN password_hash DROP NOT NULL,
        ADD COLUMN password_link_hash text NULL,
        ADD COLUMN password_link_expires_at timestamptz NULL,
        ADD CONSTRAINT users_password_link_complete
          CHECK ((password_link_hash IS NULL) = (password_link_expires_at IS NULL))`);
    // El link se busca por su hash: único para que un hash no lleve nunca a dos usuarios.
    await q.query(
      `CREATE UNIQUE INDEX users_password_link_hash ON users (password_link_hash) WHERE password_link_hash IS NOT NULL`,
    );
  }

  async down(q: QueryRunner) {
    const [{ count }] = (await q.query(`SELECT count(*)::int AS count FROM users WHERE password_hash IS NULL`)) as {
      count: number;
    }[];
    if (count > 0) {
      throw new Error(
        `Hay ${count} usuarios sin contraseña: mandales el link para que la elijan antes de revertir esta migración.`,
      );
    }
    await q.query(`DROP INDEX IF EXISTS users_password_link_hash`);
    await q.query(`
      ALTER TABLE users
        DROP CONSTRAINT users_password_link_complete,
        DROP COLUMN password_link_expires_at,
        DROP COLUMN password_link_hash,
        ALTER COLUMN password_hash SET NOT NULL`);
  }
}
