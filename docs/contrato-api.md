# Contrato de la API — cancha-ya-api

Lo mantiene la skill `/contrato-api`. Los tipos de `cancha-ya-frontend/lib/types` y `cancha-ya-dashboard/lib/types` son espejo de este archivo.

**Convenciones**
- Base local: `http://localhost:3001`.
- Fechas: ISO 8601 en UTC (`2026-12-02T00:00:00.000Z`). El cliente las muestra en `timezone` del club.
- Fechas de calendario: `YYYY-MM-DD` en hora del club.
- Dinero: pesos enteros, sin centavos.
- Errores: `{ statusCode, code, message }`. `message` está en español para mostrar; `code` es estable para lógica.
- Sesión del panel: cookie `cy_session` (httpOnly, 12 h). El cliente usa `credentials: 'include'`.
- CSRF: todo POST/PATCH/DELETE que venga de un navegador tiene que traer un `Origin` incluido en `CORS_ORIGINS`. Si no, la API responde 403 `BAD_ORIGIN`.
- **Día calendario y jornada.** En las rutas públicas un turno pertenece al día en que **empieza**: un 00:30 del sábado aparece el sábado. En la agenda del panel el día es la **jornada**: el viernes incluye la madrugada de la franja nocturna del viernes.

## Público (jugador, sin cuenta)

| Método | Ruta | Respuesta / notas |
|---|---|---|
| GET | `/public/clubs/:slug` | `{ name, slug, address, city, phone, timezone, cancellationHours, bookingWindowDays, today, sports[{code,name}], courts[{id,name,description,sportCode,slotMinutes,priceFrom,priceTo}] }` |
| GET | `/public/clubs/:slug/availability?date=YYYY-MM-DD&sport=futbol5` | `{ date, timezone, courts[{ id, name, sportCode, slotMinutes, slots[{startsAt,endsAt,price,available}] }] }`. Nunca dice quién reservó. |
| POST | `/public/clubs/:slug/bookings` | Body `{ courtId, startsAt (ISO con zona), name, phone }` → `{ manageToken, code, status, startsAt, endsAt, price, customerName, cancellableUntil, court{id,name,sportCode}, club{name,slug,address,phone,timezone} }`. Límite: 5 por minuto. |
| GET | `/public/bookings/:token` | La misma forma, sin `manageToken`. El link vence 7 días después del turno (404). |
| POST | `/public/bookings/:token/cancel` | La misma forma con `status: 'cancelled'`. |

**Códigos de error del flujo de reserva:**
- `SLOT_TAKEN` (409): otro equipo ganó el horario. El cliente refresca la grilla.
- `SLOT_NOT_OFFERED` (422): el horario no existe en las franjas de la cancha.
- `TOO_SOON` (422): el turno empieza antes de la anticipación mínima del club.
- `OUT_OF_WINDOW` (422): fuera de los días habilitados para reservar.
- `BAD_PHONE` (400): el teléfono no es un número argentino válido.
- `TOO_MANY_BOOKINGS` (422): el teléfono superó el máximo de reservas futuras.
- `TOO_LATE_TO_CANCEL` (422): ya pasó el plazo para cancelar online.
- `NOT_ACTIVE` (409): la reserva ya estaba cancelada.
- `CLUB_SUSPENDED` (410): el club no está tomando reservas online.
- `NOT_FOUND` (404).

## Auth (panel del club)

| Método | Ruta | Notas |
|---|---|---|
| POST | `/auth/login` | `{ email, password }` → setea la cookie y responde `Me`. Límite: 5 por minuto. Error `BAD_CREDENTIALS` con mensaje genérico. |
| POST | `/auth/logout` | 204, borra la cookie. |
| GET | `/auth/me` | `Me = { id, name, email, clubs[{ id, name, slug, role: 'owner'\|'staff' }] }` |

## Panel (`/clubs/:clubId/**`)

Para todas estas rutas el usuario tiene que ser miembro del club. Si no lo es, la respuesta es 404.

| Método | Ruta | Notas |
|---|---|---|
| GET | `/clubs/:clubId` | `{ id, name, slug, timezone, cancellationHours, lifecycle }` |
| GET | `/clubs/:clubId/courts` | `[{ id, name, description, sportCode, slotMinutes, active, priceRules[{id,dayOfWeek,startMinute,endMinute,price}] }]` |
| GET | `/clubs/:clubId/agenda?date=YYYY-MM-DD` | `{ date, timezone, courts[{ id, name, sportCode, slotMinutes, slots[{startsAt,endsAt,price,free}] }], bookings[PanelBooking], recurringConflicts[{id,recurringBookingId,courtId,startsAt,label,customerName}] }`. Es la jornada del club. |
| POST | `/clubs/:clubId/bookings` | Body `{ kind: 'booking'\|'block', courtId, startsAt, endsAt, customerName?, customerPhone?, price?, blockReason? }`. Duración en múltiplos de 15 min. Sin `price`, toma el de la franja. Puede devolver `SLOT_TAKEN`. |
| POST | `/clubs/:clubId/bookings/:bookingId/cancel` | → `PanelBooking` cancelada. |

`PanelBooking = { id, courtId, startsAt, endsAt, status, kind, source: 'web'|'manual'|'recurring', code, price, blockReason, recurringBookingId, customer: { name, phone } | null }`

## Pendiente (siguiente etapa del MVP)

**Seguridad, señalado en la revisión del 2026-11-30:**
- Freno al acaparamiento de turnos: captcha (Turnstile) y tope por club y por hora en las reservas web.
- Revocar la sesión al hacer logout (`session_version`) y bloqueo por cuenta en el login.
- Guardar el nombre ingresado en cada reserva (snapshot), así un tercero no puede atribuirle turnos a otro jugador con su teléfono.
- Verificar el teléfono (OTP o WhatsApp).
- CSP completa en los clientes.
- No loguear `/public/bookings/*` cuando se agregue el logging de requests.
- **Deploy:** la API tiene que quedar en el mismo dominio que el dashboard (`api.canchaya.com.ar`, no `*.up.railway.app`), y hay que configurar `TRUST_PROXY_HOPS` según el hosting.

**Producto:**
- Resolver los conflictos de turnos fijos desde el panel. Hoy se guardan y se avisan en la agenda.

- ABM de canchas y franjas de precio.
- ABM de turnos fijos con conflictos.
- Equipo del club (invitar encargados).
- Aviso al club cuando entra una reserva.
- Rutas `/admin/**` para cancha-ya-admin.
