---
name: migracion-typeorm
description: Crea, revisa y corre migraciones TypeORM/Postgres en pelota-ya-api de forma segura (reversibles, sin pérdida de datos, con constraints como la anti-solapamiento de reservas). Usar al cambiar cualquier entity, agregar índices/constraints, o cuando una migración falla.
argument-hint: [cambio de esquema]
---

# Migración — $ARGUMENTS

## Reglas
1. **Nunca `synchronize: true`** fuera de tests. Todo cambio de esquema = migración versionada.
2. Generar y **leer** el SQL generado: `npm run migration:generate -- migrations/<NombreEnPascal>`. TypeORM a veces genera DROP + CREATE donde querías un RENAME → reescribir a mano.
3. Toda migración tiene `down()` que funciona. Probar `migration:run` → `migration:revert` → `migration:run` en local.
4. **Cambios destructivos en dos pasos** (datos de clubes reales):
   - Renombrar columna: agregar nueva → copiar datos → deploy que lee la nueva → borrar vieja en otra migración.
   - `NOT NULL` en columna existente: agregar nullable → backfill → `SET NOT NULL`.
5. Índices en tablas grandes (`bookings`): `CREATE INDEX CONCURRENTLY` en migración con `transaction = false`.
   **Versión del club** (`ClubVersions`): las tablas que se ven en la agenda o la campana tienen un trigger diferido que avisa al panel que algo cambió. Una tabla nueva de ese tipo necesita el suyo. Y si una migración actualiza filas de esas tablas y después les hace `ALTER TABLE`, antes va `SET CONSTRAINTS ALL IMMEDIATE`: sin eso falla con "pending trigger events", y solo cuando hay datos (en producción, no en CI).
6. Constraints de dominio en SQL a mano (TypeORM no las genera):

```ts
export class BookingsNoOverlap1733000000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE EXTENSION IF NOT EXISTS btree_gist`);
    await q.query(`
      ALTER TABLE bookings ADD CONSTRAINT bookings_no_overlap
      EXCLUDE USING gist (court_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
      WHERE (status IN ('confirmed','pending_payment'))`);
    await q.query(`ALTER TABLE bookings ADD CONSTRAINT bookings_valid_range CHECK (ends_at > starts_at)`);
    await q.query(`CREATE UNIQUE INDEX bookings_recurring_unique ON bookings (recurring_booking_id, starts_at) WHERE recurring_booking_id IS NOT NULL`);
  }
  async down(q: QueryRunner) {
    await q.query(`DROP INDEX IF EXISTS bookings_recurring_unique`);
    await q.query(`ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_valid_range`);
    await q.query(`ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_no_overlap`);
  }
}
```

## Índices que el MVP necesita
- `bookings (court_id, starts_at)` · `bookings (club_id, starts_at)` para la agenda del día.
- `clubs (slug)` único · `customers (club_id, phone_e164)` único · `club_members (user_id, club_id)` único.
- `price_rules (court_id, day_of_week)`.

## Checklist antes de dar por terminada
- [ ] SQL revisado a mano · [ ] `down` probado · [ ] seed sigue funcionando · [ ] tests de integración verdes · [ ] nada de `DROP` sobre datos sin plan de backfill.
- Producción: las migraciones se corren en el deploy por pipeline, **no a mano** desde una máquina local (el comando `migration:run:prod` está bloqueado para Claude a propósito).
