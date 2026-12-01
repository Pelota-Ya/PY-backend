import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 1. Defensa en profundidad multi-club: una reserva o turno fijo no puede apuntar a una cancha o cliente
 *    de OTRO club, aunque el código se olvide de filtrar (FKs compuestas con club_id).
 * 2. Tabla de conflictos de turnos fijos (fechas que no se pudieron agendar).
 */
export class TenantFksAndRecurringConflicts1764547200000 implements MigrationInterface {
  name = 'TenantFksAndRecurringConflicts1764547200000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE courts ADD CONSTRAINT courts_id_club_uq UNIQUE (id, club_id)`);
    await q.query(`ALTER TABLE customers ADD CONSTRAINT customers_id_club_uq UNIQUE (id, club_id)`);
    await q.query(`ALTER TABLE recurring_bookings ADD CONSTRAINT recurring_bookings_id_club_uq UNIQUE (id, club_id)`);

    await q.query(
      `ALTER TABLE bookings ADD CONSTRAINT bookings_court_same_club FOREIGN KEY (court_id, club_id) REFERENCES courts (id, club_id) ON DELETE CASCADE`,
    );
    await q.query(
      `ALTER TABLE bookings ADD CONSTRAINT bookings_customer_same_club FOREIGN KEY (customer_id, club_id) REFERENCES customers (id, club_id)`,
    );
    await q.query(
      `ALTER TABLE recurring_bookings ADD CONSTRAINT recurring_court_same_club FOREIGN KEY (court_id, club_id) REFERENCES courts (id, club_id) ON DELETE CASCADE`,
    );
    await q.query(
      `ALTER TABLE recurring_bookings ADD CONSTRAINT recurring_customer_same_club FOREIGN KEY (customer_id, club_id) REFERENCES customers (id, club_id) ON DELETE CASCADE`,
    );

    await q.query(`
      CREATE TABLE recurring_conflicts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        club_id uuid NOT NULL,
        recurring_booking_id uuid NOT NULL,
        starts_at timestamptz NOT NULL,
        resolved boolean NOT NULL DEFAULT false,
        CONSTRAINT recurring_conflicts_rule_same_club FOREIGN KEY (recurring_booking_id, club_id)
          REFERENCES recurring_bookings (id, club_id) ON DELETE CASCADE,
        CONSTRAINT recurring_conflicts_uq UNIQUE (recurring_booking_id, starts_at)
      )`);
    await q.query(
      `CREATE INDEX recurring_conflicts_club_idx ON recurring_conflicts (club_id, starts_at) WHERE NOT resolved`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS recurring_conflicts`);
    await q.query(`ALTER TABLE recurring_bookings DROP CONSTRAINT IF EXISTS recurring_customer_same_club`);
    await q.query(`ALTER TABLE recurring_bookings DROP CONSTRAINT IF EXISTS recurring_court_same_club`);
    await q.query(`ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_customer_same_club`);
    await q.query(`ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_court_same_club`);
    await q.query(`ALTER TABLE recurring_bookings DROP CONSTRAINT IF EXISTS recurring_bookings_id_club_uq`);
    await q.query(`ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_id_club_uq`);
    await q.query(`ALTER TABLE courts DROP CONSTRAINT IF EXISTS courts_id_club_uq`);
  }
}
