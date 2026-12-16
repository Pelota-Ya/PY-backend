import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cada fecha de un turno fijo se identifica por su día (`occurrence_date`) y no por la hora a la que empieza: así se
 * puede mover una sola fecha de hora o de cancha sin que el job vuelva a agendar la original.
 * `occurrence_moved`: el encargado la cambió a mano; editar el turno fijo no la toca.
 */
export class BookingOccurrenceDate1765843200000 implements MigrationInterface {
  name = 'BookingOccurrenceDate1765843200000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings ADD COLUMN occurrence_date date NULL`);
    await q.query(`ALTER TABLE bookings ADD COLUMN occurrence_moved boolean NOT NULL DEFAULT false`);
    await q.query(`
      UPDATE bookings b SET occurrence_date = (b.starts_at AT TIME ZONE c.timezone)::date
      FROM clubs c WHERE c.id = b.club_id AND b.recurring_booking_id IS NOT NULL`);
    // Dos filas del mismo turno fijo en el mismo día (la hora cambió): queda la activa o, si no hay, la última.
    await q.query(`
      UPDATE bookings SET recurring_booking_id = NULL, occurrence_date = NULL
      WHERE id IN (
        SELECT id FROM (
          SELECT id, row_number() OVER (
            PARTITION BY recurring_booking_id, occurrence_date
            ORDER BY (status <> 'cancelled') DESC, created_at DESC, id
          ) AS n
          FROM bookings WHERE recurring_booking_id IS NOT NULL
        ) t WHERE n > 1
      )`);
    await q.query(`DROP INDEX bookings_recurring_occurrence_uq`);
    await q.query(
      `CREATE UNIQUE INDEX bookings_recurring_occurrence_uq ON bookings (recurring_booking_id, occurrence_date) WHERE recurring_booking_id IS NOT NULL`,
    );
    // Sin fecha, el índice único no la protege (los NULL no chocan entre sí) y el job la duplicaría.
    await q.query(
      `ALTER TABLE bookings ADD CONSTRAINT bookings_occurrence_date_chk CHECK (recurring_booking_id IS NULL OR occurrence_date IS NOT NULL)`,
    );
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE bookings DROP CONSTRAINT bookings_occurrence_date_chk`);
    await q.query(`DROP INDEX bookings_recurring_occurrence_uq`);
    await q.query(
      `CREATE UNIQUE INDEX bookings_recurring_occurrence_uq ON bookings (recurring_booking_id, starts_at) WHERE recurring_booking_id IS NOT NULL`,
    );
    await q.query(`ALTER TABLE bookings DROP COLUMN occurrence_moved`);
    await q.query(`ALTER TABLE bookings DROP COLUMN occurrence_date`);
  }
}
