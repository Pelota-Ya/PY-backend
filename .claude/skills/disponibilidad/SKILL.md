---
name: disponibilidad
description: Implementa o modifica el cálculo de horarios disponibles (slots), precios por franja y creación de reservas sin solapamiento en cancha-ya-api. Usar al tocar availability/, bookings/, price-rules/ o recurring-bookings/, o ante bugs de "aparece un horario que no va", "se pisaron dos turnos" o "el precio está mal".
---

# Disponibilidad y reservas

Antes de tocar nada, leer la skill raíz `dominio-reservas` (reglas e invariantes) y su `casos-borde.md`.

## Arquitectura
```
availability/
├── core/
│   ├── build-slots.ts        // (priceRules, date, tz, slotMinutes) → Slot[]   PURA
│   ├── subtract-busy.ts      // (slots, busyIntervals) → Slot[]                PURA
│   └── interval.ts           // overlaps([a,b),[c,d)), helpers de tiempo        PURA
├── availability.service.ts   // trae datos (rules, bookings) y llama al core
└── tests/                    // tests del core: tabla de casos, sin DB
```
El core **no** importa TypeORM ni Nest, no llama `new Date()` (recibe `now` como parámetro). Así los tests son deterministas.

## Crear una reserva (servicio)
```ts
async createPublicBooking(slug: string, dto: CreatePublicBookingDto) {
  const club = await this.clubs.findBySlugOrFail(slug);
  const court = await this.courts.findActiveOrFail(club.id, dto.courtId);
  const slot = this.availability.resolveSlot(court, dto.startsAt, now()); // valida alineación, ventana, pasado, franja
  const customer = await this.customers.upsertByPhone(club.id, dto.name, dto.phone);
  await this.bookingLimits.assertCanBook(club, customer);                // tope de reservas futuras
  try {
    return await this.bookings.insert({ clubId: club.id, courtId: court.id, customerId: customer.id,
      startsAt: slot.startsAt, endsAt: slot.endsAt, price: slot.price, source: 'web', kind: 'booking',
      status: 'confirmed', manageToken: generateToken() });
  } catch (e) {
    if (isPgError(e, '23P01')) throw new ConflictException({ code: 'SLOT_TAKEN', message: 'Ese horario se acaba de ocupar. Elegí otro.' });
    throw e;
  }
}
```
- **No** hacer "SELECT para ver si está libre y después INSERT" como única protección: hay carrera. La constraint es la garantía; el chequeo previo solo mejora el mensaje.
- Todo dentro de una transacción si se escriben varias tablas.

## Endpoints públicos de disponibilidad
`GET /public/clubs/:slug/availability?date=2026-12-02&sport=padel` →
```json
{ "date": "2026-12-02", "timezone": "America/Argentina/Buenos_Aires",
  "courts": [{ "id": "…", "name": "Cancha 1", "sport": "padel", "slotMinutes": 90,
    "slots": [{ "startsAt": "2026-12-02T18:00:00-03:00", "endsAt": "…", "price": 24000, "available": true }] }] }
```
Nunca incluir quién reservó. Cachear como máximo unos segundos (la disponibilidad cambia).

## Tests obligatorios al tocar esta zona
Tabla de casos con `it.each` cubriendo todo `casos-borde.md` relevante + un test de integración de concurrencia: dos `createPublicBooking` en `Promise.all` sobre el mismo slot → exactamente uno falla con `SLOT_TAKEN`. Correr con `TZ=UTC` y con `TZ=America/Argentina/Buenos_Aires`.
