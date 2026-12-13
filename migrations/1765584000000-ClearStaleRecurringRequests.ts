import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Un pedido de turno fijo (`recurring_request = 'pending'`) solo vale mientras la reserva esté activa. Una reserva deja
 * de estarlo por muchos caminos (la cancela el jugador, el club, el vencimiento de la aprobación, la baja de un turno
 * fijo, el job que la da por jugada, "no vino"…), así que la regla la cumple la base y no cada uno de ellos:
 * un trigger pasa el pedido a null cuando la reserva queda inactiva. Y se limpian los que ya quedaron colgados.
 */
export class ClearStaleRecurringRequests1765584000000 implements MigrationInterface {
  name = 'ClearStaleRecurringRequests1765584000000';

  async up(q: QueryRunner) {
    await q.query(`
      CREATE FUNCTION bookings_clear_stale_recurring_request() RETURNS trigger AS $$
      BEGIN
        NEW.recurring_request := NULL;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql`);
    // Mismos estados activos que ACTIVE_STATUSES (src/bookings/booking.entity.ts) y que bookings_no_overlap.
    await q.query(`
      CREATE TRIGGER bookings_clear_stale_recurring_request
      BEFORE INSERT OR UPDATE OF status, recurring_request ON bookings
      FOR EACH ROW
      WHEN (NEW.recurring_request = 'pending' AND NEW.status NOT IN ('confirmed','pending_approval'))
      EXECUTE FUNCTION bookings_clear_stale_recurring_request()`);
    await q.query(`
      UPDATE bookings SET recurring_request = NULL
      WHERE recurring_request = 'pending' AND status NOT IN ('confirmed','pending_approval')`);
  }

  /** No se vuelven a poner en 'pending' los que se limpiaron: la API ya los mostraba como null. */
  async down(q: QueryRunner) {
    await q.query(`DROP TRIGGER IF EXISTS bookings_clear_stale_recurring_request ON bookings`);
    await q.query(`DROP FUNCTION IF EXISTS bookings_clear_stale_recurring_request()`);
  }
}
