import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Logo, banner y fotos del complejo de cada club. Se guarda la clave del archivo en el almacenamiento, no la URL:
 * cambiar de proveedor (Supabase → AWS) o sumar un CDN no requiere migrar datos.
 * Un solo logo y un solo banner por club (índices únicos parciales). Tabla nueva: no hace falta CONCURRENTLY.
 */
export class ClubImages1766966400000 implements MigrationInterface {
  name = 'ClubImages1766966400000';

  async up(q: QueryRunner) {
    await q.query(`
      CREATE TABLE club_images (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        kind varchar NOT NULL CHECK (kind IN ('logo', 'banner', 'photo')),
        storage_key varchar NOT NULL UNIQUE,
        width int NOT NULL CHECK (width > 0),
        height int NOT NULL CHECK (height > 0),
        position int NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE UNIQUE INDEX club_images_one_logo ON club_images (club_id) WHERE kind = 'logo'`);
    await q.query(`CREATE UNIQUE INDEX club_images_one_banner ON club_images (club_id) WHERE kind = 'banner'`);
    await q.query(`CREATE INDEX club_images_club_idx ON club_images (club_id, kind, position)`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE club_images`);
  }
}
