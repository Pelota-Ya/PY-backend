import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Qué turno buscaba la visita cuando se encontró el día lleno, eligió un horario o se le ocupó al confirmar: día de la
 * semana y hora local, nunca la fecha. El horario elegido se borra si la visita reservó (si no, con el día de la
 * visita alcanzaría para dar con la reserva). Es la "demanda no atendida" del admin.
 * Columnas nullable sin default: agregarlas no reescribe la tabla.
 */
export class VisitWantedSlot1766793600000 implements MigrationInterface {
  name = 'VisitWantedSlot1766793600000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE visit_events ADD COLUMN wanted_day smallint, ADD COLUMN wanted_hour smallint`);
    await q.query(
      `ALTER TABLE visit_events
         ADD CONSTRAINT visit_events_wanted_day_ck CHECK (wanted_day BETWEEN 0 AND 6),
         ADD CONSTRAINT visit_events_wanted_hour_ck CHECK (wanted_hour BETWEEN 0 AND 23)`,
    );
  }

  async down(q: QueryRunner) {
    await q.query(
      `ALTER TABLE visit_events DROP CONSTRAINT IF EXISTS visit_events_wanted_hour_ck,
         DROP CONSTRAINT IF EXISTS visit_events_wanted_day_ck`,
    );
    await q.query(`ALTER TABLE visit_events DROP COLUMN wanted_hour, DROP COLUMN wanted_day`);
  }
}
