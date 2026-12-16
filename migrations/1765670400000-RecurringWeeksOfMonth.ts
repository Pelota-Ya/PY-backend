import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Turnos fijos que no van todas las semanas: "el 1º y el 2º lunes de cada mes". Los que ya existen quedan con todas
 * las semanas (el 5º incluido), que es como funcionaban.
 */
export class RecurringWeeksOfMonth1765670400000 implements MigrationInterface {
  name = 'RecurringWeeksOfMonth1765670400000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE recurring_bookings ADD COLUMN weeks_of_month smallint[] NOT NULL DEFAULT '{1,2,3,4,5}'`);
    await q.query(`
      ALTER TABLE recurring_bookings ADD CONSTRAINT recurring_bookings_weeks_of_month_chk
      CHECK (cardinality(weeks_of_month) BETWEEN 1 AND 5 AND weeks_of_month <@ '{1,2,3,4,5}'::smallint[])`);
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE recurring_bookings DROP CONSTRAINT recurring_bookings_weeks_of_month_chk`);
    await q.query(`ALTER TABLE recurring_bookings DROP COLUMN weeks_of_month`);
  }
}
