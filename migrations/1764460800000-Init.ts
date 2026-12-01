import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Esquema inicial del MVP. Escrita a mano (no generada) porque las constraints de dominio
 * —sobre todo bookings_no_overlap— TypeORM no las genera.
 */
export class Init1764460800000 implements MigrationInterface {
  name = 'Init1764460800000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE EXTENSION IF NOT EXISTS btree_gist`);
    await q.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);

    await q.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        email varchar NOT NULL UNIQUE,
        name varchar NOT NULL,
        password_hash varchar NOT NULL,
        platform_role varchar NULL CHECK (platform_role IN ('superadmin','support','sales')),
        active boolean NOT NULL DEFAULT true
      )`);

    await q.query(`
      CREATE TABLE clubs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        name varchar NOT NULL,
        slug varchar NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{3,60}$'),
        address varchar NOT NULL,
        city varchar NOT NULL,
        phone varchar NULL,
        lat double precision NULL,
        lng double precision NULL,
        timezone varchar NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
        cancellation_hours int NOT NULL DEFAULT 3 CHECK (cancellation_hours >= 0),
        booking_window_days int NOT NULL DEFAULT 14 CHECK (booking_window_days BETWEEN 1 AND 90),
        min_lead_minutes int NOT NULL DEFAULT 30 CHECK (min_lead_minutes >= 0),
        max_active_bookings_per_phone int NOT NULL DEFAULT 3 CHECK (max_active_bookings_per_phone >= 1),
        lifecycle varchar NOT NULL DEFAULT 'onboarding'
          CHECK (lifecycle IN ('lead','onboarding','pilot','active','suspended','churned'))
      )`);

    await q.query(`
      CREATE TABLE club_members (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        role varchar NOT NULL CHECK (role IN ('owner','staff')),
        UNIQUE (user_id, club_id)
      )`);

    await q.query(`CREATE TABLE sports (code varchar PRIMARY KEY, name varchar NOT NULL)`);
    await q.query(`
      INSERT INTO sports (code, name) VALUES
        ('futbol5','Fútbol 5'), ('futbol7','Fútbol 7'), ('futbol11','Fútbol 11'), ('padel','Pádel'),
        ('tenis','Tenis'), ('voley','Vóley'), ('handball','Handball'), ('basquet','Básquet'), ('otro','Otro')`);

    await q.query(`
      CREATE TABLE courts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        name varchar NOT NULL,
        description varchar NULL,
        sport_code varchar NOT NULL REFERENCES sports(code),
        slot_minutes int NOT NULL CHECK (slot_minutes BETWEEN 15 AND 300),
        active boolean NOT NULL DEFAULT true,
        sort_order int NOT NULL DEFAULT 0
      )`);
    await q.query(`CREATE INDEX courts_club_idx ON courts (club_id)`);

    await q.query(`
      CREATE TABLE price_rules (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        court_id uuid NOT NULL REFERENCES courts(id) ON DELETE CASCADE,
        day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
        start_minute smallint NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
        end_minute smallint NOT NULL CHECK (end_minute BETWEEN 0 AND 1440),
        price int NOT NULL CHECK (price >= 0)
      )`);
    await q.query(`CREATE INDEX price_rules_court_day_idx ON price_rules (court_id, day_of_week)`);

    await q.query(`
      CREATE TABLE customers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        name varchar NOT NULL,
        phone_e164 varchar NOT NULL CHECK (phone_e164 ~ '^\\+[1-9][0-9]{7,14}$'),
        UNIQUE (club_id, phone_e164)
      )`);

    await q.query(`
      CREATE TABLE recurring_bookings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        court_id uuid NOT NULL REFERENCES courts(id) ON DELETE CASCADE,
        customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        label varchar NULL,
        day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
        start_minute smallint NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
        duration_minutes smallint NOT NULL CHECK (duration_minutes BETWEEN 15 AND 300),
        price int NULL CHECK (price >= 0),
        starts_on date NOT NULL,
        ends_on date NULL CHECK (ends_on IS NULL OR ends_on >= starts_on),
        active boolean NOT NULL DEFAULT true
      )`);

    await q.query(`
      CREATE TABLE bookings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        club_id uuid NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        court_id uuid NOT NULL REFERENCES courts(id) ON DELETE CASCADE,
        customer_id uuid NULL REFERENCES customers(id) ON DELETE SET NULL,
        starts_at timestamptz NOT NULL,
        ends_at timestamptz NOT NULL,
        price int NULL CHECK (price >= 0),
        status varchar NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','cancelled','no_show','completed')),
        kind varchar NOT NULL DEFAULT 'booking' CHECK (kind IN ('booking','block')),
        source varchar NOT NULL CHECK (source IN ('web','manual','recurring')),
        code varchar NULL,
        manage_token_hash varchar NULL UNIQUE,
        block_reason varchar NULL,
        recurring_booking_id uuid NULL REFERENCES recurring_bookings(id) ON DELETE SET NULL,
        cancelled_at timestamptz NULL,
        cancelled_by varchar NULL CHECK (cancelled_by IN ('customer','club','system')),
        created_by_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT bookings_valid_range CHECK (ends_at > starts_at),
        CONSTRAINT bookings_customer_or_block CHECK (kind = 'block' OR customer_id IS NOT NULL),
        CONSTRAINT bookings_no_overlap EXCLUDE USING gist (
          court_id WITH =,
          tstzrange(starts_at, ends_at, '[)') WITH &&
        ) WHERE (status = 'confirmed')
      )`);
    await q.query(`CREATE INDEX bookings_club_starts_idx ON bookings (club_id, starts_at)`);
    await q.query(`CREATE INDEX bookings_court_starts_idx ON bookings (court_id, starts_at)`);
    await q.query(`CREATE INDEX bookings_customer_idx ON bookings (customer_id) WHERE customer_id IS NOT NULL`);
    await q.query(`CREATE UNIQUE INDEX bookings_club_code_uq ON bookings (club_id, code) WHERE code IS NOT NULL`);
    await q.query(
      `CREATE UNIQUE INDEX bookings_recurring_occurrence_uq ON bookings (recurring_booking_id, starts_at) WHERE recurring_booking_id IS NOT NULL`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS bookings`);
    await q.query(`DROP TABLE IF EXISTS recurring_bookings`);
    await q.query(`DROP TABLE IF EXISTS customers`);
    await q.query(`DROP TABLE IF EXISTS price_rules`);
    await q.query(`DROP TABLE IF EXISTS courts`);
    await q.query(`DROP TABLE IF EXISTS sports`);
    await q.query(`DROP TABLE IF EXISTS club_members`);
    await q.query(`DROP TABLE IF EXISTS clubs`);
    await q.query(`DROP TABLE IF EXISTS users`);
  }
}
