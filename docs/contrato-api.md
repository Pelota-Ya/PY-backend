# Contrato de la API — pelota-ya-api

Lo mantiene la skill `/contrato-api`. Los tipos de `pelota-ya-frontend/lib/types` y `pelota-ya-dashboard/lib/types` son espejo de este archivo.

**Convenciones**
- Base local: `http://localhost:3001`.
- Fechas: ISO 8601 en UTC (`2026-12-02T00:00:00.000Z`). El cliente las muestra en `timezone` del club.
- Fechas de calendario: `YYYY-MM-DD` en hora del club.
- Dinero: pesos enteros, sin centavos.
- Errores: `{ statusCode, code, message, details? }`. `message` está en español para mostrar; `code` es estable para lógica; `details` (solo en algunos errores) trae datos para resolverlo.
- Sesión del panel: cookie `py_session` (httpOnly, 12 h). El cliente usa `credentials: 'include'`.
- CSRF: todo POST/PATCH/DELETE que venga de un navegador tiene que traer un `Origin` incluido en `CORS_ORIGINS`. Si no, la API responde 403 `BAD_ORIGIN`.
- **Día calendario y jornada.** En las rutas públicas un turno pertenece al día en que **empieza**: un 00:30 del sábado aparece el sábado. En la agenda del panel el día es la **jornada**: el viernes incluye la madrugada de la franja nocturna del viernes.

## Público (jugador, sin cuenta)

| Método | Ruta | Respuesta / notas |
|---|---|---|
| GET | `/public/clubs/:slug` | `{ name, slug, address, city, phone, timezone, cancellationHours, bookingWindowDays, playersChooseCourt, today, sports[{code,name}], courts[{id,name,description,sportCode,slotMinutes,priceFrom,priceTo}] }` |
| GET | `/public/clubs/:slug/availability?date=YYYY-MM-DD&sport=futbol5` | `{ date, timezone, courts[{ id, name, sportCode, slotMinutes, slots[{startsAt,endsAt,price,available,unavailable}] }] }`. `unavailable`: `null` si se puede reservar; si no, `taken` (ocupado), `past` (ya empezó) o `too_soon` (libre pero empieza antes de la anticipación mínima del club: se reserva llamando). Nunca dice quién reservó. |
| POST | `/public/clubs/:slug/bookings` | Body `{ courtId, startsAt (ISO con zona), name, phone, turnstileToken, wantsRecurring? }` → `{ manageToken, code, status: 'confirmed'|'pending_approval', startsAt, endsAt, price, customerName, cancellableUntil, approvalExpiresAt, cancelReason: 'approval_expired'|null, cancelledBy: 'customer'|'club'|'system'|null, approvedAt, recurringRequest: 'pending'|'approved'|'rejected'|null, court{id,name,sportCode,sportName}, club{name,slug,address,phone,timezone,playersChooseCourt} }`. Límite: 5 por minuto. `wantsRecurring: true` = "quiero este horario todas las semanas": la reserva se hace igual y el pedido le llega al club (`recurringRequest: 'pending'`); `approved` = el club lo hizo turno fijo, `rejected` = no lo aprobó (la reserva sigue en pie), `null` = sin pedido, o pedido sin resolver de una reserva que ya no está activa. **Asignación de cancha:** si `playersChooseCourt` es `false` (por defecto), `courtId` solo indica deporte, duración y precio: la API asigna la primera cancha libre del mismo deporte y duración en el orden del club (`sortOrder`), y solo pasa a otra si cuesta lo mismo que la pedida. `SLOT_TAKEN` recién cuando no queda ninguna. Con `false`, el cliente no le muestra la cancha al jugador (usa el deporte). `turnstileToken` = token del captcha invisible de Cloudflare Turnstile. `approvalExpiresAt` solo viene con `pending_approval`: si el club no la aprueba antes de esa hora, se cancela sola (`cancelReason: 'approval_expired'`). Un turno que empieza en menos de 2 h nunca queda pendiente. `cancelledBy` dice quién la canceló: el cliente muestra "Cancelaste" solo con `customer`. `approvedAt` (ISO o null) viene si el club la aprobó a mano: el cliente muestra "El club confirmó tu turno". `customerName` es el nombre que escribió quien reservó, nunca el que el club tiene guardado para ese teléfono. |
| GET | `/public/bookings/:token` | La misma forma, sin `manageToken`. El link vence 7 días después del turno (404). |
| POST | `/public/bookings/:token/cancel` | La misma forma con `status: 'cancelled'`. Una reserva pendiente se puede cancelar siempre (la política de cancelación es para confirmadas). |

**Códigos de error del flujo de reserva:**
- `SLOT_TAKEN` (409): otro equipo ganó el horario. El cliente refresca la grilla.
- `SLOT_NOT_OFFERED` (422): el horario no existe en las franjas de la cancha.
- `TOO_SOON` (422): el turno empieza antes de la anticipación mínima del club.
- `OUT_OF_WINDOW` (422): fuera de los días habilitados para reservar.
- `BAD_PHONE` (400): el teléfono no es un número argentino válido. En el admin: `CLUB_PHONE` (WhatsApp del club) y `OWNER_PHONE` (celular del dueño), para marcar el campo correcto.
- `CAPTCHA_FAILED` (400): falta el token de Turnstile o Cloudflare lo rechazó. El cliente regenera el captcha y reintenta.
- `TOO_MANY_BOOKINGS` (422): el número no puede reservar más por la web. Cubre dos casos con **la misma respuesta**, para no revelarle a un tercero el estado de un número: superó el tope de reservas web activas de su nivel (nuevo 2, conocido 7, de confianza sin tope; cada club lo configura), o el club lo bloqueó (a mano o por 2 "no vino" en 90 días). Los turnos que carga el club no cuentan para el tope.
- `TOO_LATE_TO_CANCEL` (422): ya pasó el plazo para cancelar online.
- `NOT_ACTIVE` (409): la reserva ya estaba cancelada.
- `CLUB_SUSPENDED` (410): el club no está tomando reservas online. El `message` lleva el nombre del club y es para mostrarle al jugador tal cual (no es un link roto: no mostrar 404). `details.phone` trae el WhatsApp del club (o `null`) para ofrecer escribirle.
- `NOT_FOUND` (404).

## Auth (panel del club)

| Método | Ruta | Notas |
|---|---|---|
| POST | `/auth/login` | `{ email, password }` → setea la cookie y responde `Me`. Límite: 5 por minuto. Error `BAD_CREDENTIALS` con mensaje genérico. |
| POST | `/auth/logout` | 204, borra la cookie. |
| GET | `/auth/me` | `Me = { id, name, email, clubs[{ id, name, slug, role: 'owner'\|'staff' }] }` |
| GET | `/auth/password-link/:token` | Público. Pantalla del link para elegir la contraseña → `{ name, clubName: string \| null }`. No gasta el link (las vistas previas de WhatsApp lo abren). Límite: 30 por minuto. Error `LINK_INVALID` (410) si venció (72 h), ya se usó, lo anuló uno nuevo o no existe; nunca dice cuál. |
| POST | `/auth/password-link/:token` | Público. `{ password }` (8 a 200 caracteres) → guarda la contraseña, gasta el link, **cierra todas las sesiones abiertas** del usuario, setea la cookie del panel y responde `Me`. Límite: 10 por minuto. Errores: `LINK_INVALID` (410); validación (400) sin gastar el link. |

Un usuario puede no tener contraseña (dueño dado de alta sin ella): `/auth/login` lo rechaza con `BAD_CREDENTIALS` hasta que use el link. Las sesiones del panel llevan la versión de sesión del usuario: si cambia (contraseña nueva por el link), las sesiones abiertas antes responden 401.

## Panel (`/clubs/:clubId/**`)

Para todas estas rutas el usuario tiene que ser miembro del club. Si no lo es, la respuesta es 404.

| Método | Ruta | Notas |
|---|---|---|
| GET | `/clubs/:clubId` | `{ id, name, slug, timezone, cancellationHours, lifecycle, webBookings: WebBookingSettings }` |
| GET | `/clubs/:clubId/courts` | `[PanelCourt]`. Cualquier encargado. `PanelCourt = { id, name, description, sportCode, slotMinutes, active, priceRules[{id,dayOfWeek,startMinute,endMinute,price}] }` |
| POST | `/clubs/:clubId/courts` | **Solo el dueño.** Body `{ id (uuid v4 que genera el formulario), name, description?, sportCode, slotMinutes (30\|45\|60\|90\|120), schedule[{ days[0–6], startMinute, endMinute, price }] }` → 201 `PanelCourt`. Reintentar con el mismo `id` no la duplica. `endMinute <= startMinute` = cruza la medianoche. Errores: `SCHEDULE_OVERLAP` (400, dos horarios se pisan), `BAD_SCHEDULE` (400, horario vacío o más corto que un turno). |
| PUT | `/clubs/:clubId/courts/:courtId` | **Solo el dueño.** Lo mismo sin `id`, más `active` y `confirmOutside?`. Reemplaza los horarios; los turnos ya reservados conservan su precio y su hora. → 200 `PanelCourt`. Errores: los de POST, `BOOKINGS_OUTSIDE_SCHEDULE` (409, `details: { bookings, recurring }`: turnos por jugar y turnos fijos que entraban en el horario anterior y no entran en el nuevo; reenviar con `confirmOutside: true` para guardar igual, los turnos siguen en pie), `COURT_HAS_BOOKINGS` (409, desactivar con turnos por jugar o turnos fijos activos), `NOT_FOUND` (cancha de otro club). Los bloqueos no cuentan como turnos afuera. |
| GET | `/clubs/:clubId/courts/:courtId/deletion` | **Solo el dueño.** Qué se pierde si se borra la cancha, para mostrarlo antes de confirmar. → `CourtDeletion = { courtName, pastBookings (turnos ya jugados que se borran del historial), upcoming[{ id, startsAt, endsAt, customerName, customerPhone }] (turnos por jugar que se cancelan), upcomingBlocks, recurring[{ id, dayOfWeek, startMinute, label, customerName }] (turnos fijos activos) }`. `NOT_FOUND` (cancha de otro club). |
| DELETE | `/clubs/:clubId/courts/:courtId` | **Solo el dueño.** Borra la cancha **de verdad, sin vuelta atrás**: horarios, todos sus turnos (jugados y por jugar), bloqueos y turnos fijos. → 200 `CourtDeletion` con lo que se borró (leído en la misma transacción), para avisar a cada jugador de `upcoming` por WhatsApp. `NOT_FOUND`. |
| GET | `/clubs/:clubId/agenda?date=YYYY-MM-DD` | `{ date, timezone, courts[{ id, name, sportCode, slotMinutes, slots[{startsAt,endsAt,price,free}] }], bookings[PanelBooking], recurringConflicts[{id,recurringBookingId,courtId,startsAt,label,customerName}] }`. Es la jornada del club. |
| POST | `/clubs/:clubId/bookings` | Body `{ kind: 'booking'\|'block', courtId, startsAt, endsAt, customerName?, customerPhone?, price?, blockReason? }`. Duración en múltiplos de 15 min. Sin `price`, toma el de la franja. Errores: `SLOT_TAKEN` (409, se pisa con otro turno o bloqueo), `PAST_DATE` (422, día que ya pasó; hoy sí se puede aunque el horario haya empezado), `OUTSIDE_HOURS` (422, un turno tiene que caer entero dentro del horario de la cancha; los bloqueos no). |
| POST | `/clubs/:clubId/bookings/:bookingId/cancel` | → `PanelBooking` cancelada. También cancela una pendiente. |
| POST | `/clubs/:clubId/bookings/:bookingId/no-show` | "No vino" → `PanelBooking` con `status: 'no_show'`. Solo si el turno ya empezó (`NOT_STARTED`) y tiene hasta 7 días (`TOO_OLD`). Con `startedAt` ("Empezó" cuenta como "vino") → `ALREADY_STARTED` (409). Dar de baja un turno fijo no cancela una fecha que ya marcaron "Empezó". Suma un strike al número. |
| POST | `/clubs/:clubId/bookings/:bookingId/start` | "Empezó" → `PanelBooking` con `startedAt`. Body `{ startedAt? (ISO con zona) }`: sin hora = ahora (si ya estaba marcado, devuelve la hora guardada sin cambiarla: dos encargados a la vez no se pisan); con hora corrige ("empezaron hace 10 min"). La hora va de 15 min antes del turno hasta ahora (se acepta 1 min adelantada por el reloj del dispositivo) y antes de `endsAt`. No cambia `startsAt`/`endsAt` ni la disponibilidad: el contador del panel dura `endsAt − startsAt` desde `startedAt`. Errores: `INVALID_STARTED_AT` (422), `TOO_OLD` (422, turno de hace más de 7 días), `NOT_A_BOOKING` (400, bloqueo), `NOT_ACTIVE` (409, cancelada, pendiente o "no vino"), `NOT_FOUND` (otro club). |
| DELETE | `/clubs/:clubId/bookings/:bookingId/start` | Deshace "Empezó" (`startedAt: null` y también `endedAt: null`) → `PanelBooking`. `NOT_ACTIVE` (409) si ya no está confirmada/jugada. |
| POST | `/clubs/:clubId/bookings/:bookingId/end` | "Terminó": se fueron y la cancha quedó libre → `PanelBooking` con `endedAt` (ahora). El panel deja de mostrar el contador de ese turno en todos los dispositivos. No cambia `startsAt`/`endsAt` ni la disponibilidad. Si ya estaba marcado, devuelve la hora guardada. Errores: `NOT_STARTED` (409, sin "Empezó"), `TOO_OLD` (422, turno de hace más de 7 días), `NOT_A_BOOKING` (400, bloqueo), `NOT_ACTIVE` (409, cancelada, pendiente o "no vino"), `NOT_FOUND` (otro club). |
| DELETE | `/clubs/:clubId/bookings/:bookingId/end` | Deshace "Terminó" (`endedAt: null`) → `PanelBooking`. `NOT_ACTIVE` (409), `TOO_OLD` (422). "Empezó" no se puede corregir a una hora posterior a `endedAt` (`INVALID_STARTED_AT`). |
| POST | `/clubs/:clubId/bookings/:bookingId/attended` | Deshace un "no vino" → `completed` (no vuelve a ocupar la cancha). |
| POST | `/clubs/:clubId/bookings/:bookingId/approve` | Aprueba una pendiente → `confirmed`. Si ya no estaba pendiente o el turno ya empezó: `NOT_ACTIVE` (409). |
| POST | `/clubs/:clubId/bookings/:bookingId/reject` | Rechaza una pendiente → `cancelled`. El horario se libera. |
| POST | `/clubs/:clubId/bookings/cancel-batch` | Body `{ bookingIds: uuid[] (1 a 50) }` → `{ cancelled }`. Máximo 50 por llamada (el panel parte listas más grandes en tandas). Cancela solo reservas **web**, activas y **futuras** del club; ignora el resto (otros clubes, turnos ya empezados, manuales y fijos). No aplica la política de cancelación. |
| GET | `/clubs/:clubId/recurring-bookings` | `[RecurringBookingView]`: turnos fijos vigentes, ordenados por día y hora. Cualquier encargado (dueño o staff) maneja los turnos fijos. |
| POST | `/clubs/:clubId/recurring-bookings` | Body `{ id (uuid v4 que genera el formulario), courtId, dayOfWeek (0–6), startMinute (0–1439, hora del club), durationMinutes? (15–300, múltiplo de 15; sin cargar, el turno de la cancha), customerName, customerPhone, label?, price? (sin cargar, el de la franja de cada fecha), startsOn? (YYYY-MM-DD, sin cargar hoy), endsOn? }` → 201 `RecurringBookingView`, con las fechas de las próximas 4 semanas ya agendadas. Reintentar con el mismo `id` no lo duplica. Errores: `RECURRING_CLASH` (409, alguna fecha futura se pisa con otro turno fijo, una reserva o un bloqueo de esa cancha; no se crea nada; `message` nombra el primero y cuenta el resto, ej. "Choca con el turno fijo de Los del laburo (martes 21:00)." o "Choca con el bloqueo del martes 8/12 de 18:00 a 20:00 (Torneo). Hay 2 choques más."; `details.total` = cantidad de choques; `details.clashes[]` = `{ type: 'booking'\|'block', bookingId, startsAt, endsAt, customerName, blockReason }` o `{ type: 'recurring', recurringBookingId, dayOfWeek, startMinute, durationMinutes, label, customerName }`, hasta 20), `OUTSIDE_HOURS` (422, no cae entero en el horario de la cancha, sin huecos en el medio), `PAST_DATE` (422), `NO_DATES` (422, no hay ningún día de esos entre `startsOn` y `endsOn`), `BAD_RANGE` (400, fin antes del inicio o duración que no es múltiplo de 15), `COURT_INACTIVE` (422), `NOT_FOUND` (cancha de otro club), `ID_TAKEN` (409, el `id` ya lo usa otro club: el formulario tiene que generar otro). |
| PATCH | `/clubs/:clubId/recurring-bookings/:id` | Editar sin dar de baja. Body con cualquiera de `{ courtId, dayOfWeek, startMinute, durationMinutes, customerName + customerPhone (van juntos), label (null o vacío lo borra), price (null = el de la franja de cada fecha) }`; lo que no se manda queda igual → `{ recurringBooking: RecurringBookingView, cancelledCount }`. **Si cambia día, hora, duración o cancha:** se valida igual que el alta y, si alguna fecha nueva choca, no se guarda nada (`RECURRING_CLASH`, misma forma que en el POST; el propio turno fijo no cuenta como choque). Las fechas futuras que empiezan a la misma hora en el horario nuevo se conservan (cambia la cancha o el final). Las salteadas siguen salteadas si ese día sigue teniendo fecha (correr la hora las muda a la hora nueva; cambiar el día de la semana las descarta). Las demás se cancelan (`cancelledCount` = las que estaban agendadas) y dejan de ser fechas del turno fijo; las nuevas se agendan en el momento y se descartan los avisos de choque viejos. **Si cambia solo cliente, nombre o precio:** se actualizan las fechas futuras agendadas sin cancelarlas. Errores: `RECURRING_CLASH` (409), `OUTSIDE_HOURS` (422), `NO_DATES` (422), `BAD_RANGE` (400), `COURT_INACTIVE` (422), `NOT_ACTIVE` (409, dado de baja), `SLOT_TAKEN` (409, muy raro: una reserva entró justo mientras se guardaba), `NOT_FOUND` (turno fijo o cancha de otro club), 400 (validación, ej. `customerName` sin `customerPhone`). |
| POST | `/clubs/:clubId/recurring-bookings/:id/end` | Baja → `{ recurringBooking: RecurringBookingView, cancelledCount }`. Deja de agendarse (`active: false`, `endsOn` = hoy), cancela sus fechas futuras y descarta sus avisos de choque. `NOT_ACTIVE` (409) si ya estaba dado de baja. No hay "pausa": para vacaciones se saltean fechas. |
| POST | `/clubs/:clubId/recurring-bookings/:id/skip` | Body `{ date: YYYY-MM-DD }` → `RecurringBookingView`. Saltea esa fecha: si estaba agendada se cancela; si todavía no (más de 4 semanas), queda guardada como salteada (sin código) y el job no la crea. Se deshace con `unskip`. Resuelve el aviso de choque de esa fecha si había. `NOT_AN_OCCURRENCE` (422, ese día no le toca), `PAST_DATE` (422), `TOO_FAR` (422, más de un año adelante), `NOT_ACTIVE` (409). |
| POST | `/clubs/:clubId/recurring-bookings/:id/unskip` | Body `{ date: YYYY-MM-DD }` → `RecurringBookingView`. Deshace "saltear": la fecha vuelve a quedar agendada (con código y el precio del turno fijo, o el de la franja), cercana o lejana. Solo salteadas del propio turno fijo (no una reserva web que canceló el jugador). Errores: `NOT_SKIPPED` (409, esa fecha no está salteada), `RECURRING_CLASH` (409, alguien ocupó el hueco; misma forma que en el alta; no cambia nada), `NOT_AN_OCCURRENCE` (422), `PAST_DATE` (422), `NOT_ACTIVE` (409), `NOT_FOUND`. |
| POST | `/clubs/:clubId/recurring-conflicts/:conflictId/resolve` | → `{ id, resolved: true }`. El aviso de choque deja de verse en la agenda. |
| GET | `/clubs/:clubId/recurring-requests` | `[PanelBooking]`: reservas web activas y futuras con pedido de turno fijo pendiente, por fecha (máx. 100). Cualquier encargado. |
| POST | `/clubs/:clubId/bookings/:bookingId/recurring-request/approve` | "Hacerlo fijo" → `{ booking: PanelBooking, recurringBooking: RecurringBookingView }`. Crea el turno fijo con el día, la hora y la duración de esa reserva (en la hora del club), desde ese día, sin fecha de fin y con el precio de la franja. La reserva pasa a ser su primera fecha (no se duplica) y, si estaba `pending_approval`, queda aprobada. Otras reservas futuras del mismo jugador justo en fechas del turno fijo (misma cancha, día, hora y duración) no chocan: pasan a ser fechas suyas (y se aprueban igual). Errores: `OUTSIDE_HOURS` (422, la cancha ya cierra antes de ese horario), `NO_CUSTOMER` (422, la reserva ya no tiene cliente), `RECURRING_CLASH` (409, igual que el alta; no se crea nada y el pedido sigue pendiente), `CUSTOMER_BLOCKED` (409, el número está bloqueado para la web), `NOT_PENDING` (409, ya resuelto o la reserva ya no está activa o ya empezó), `NOT_FOUND` (reserva de otro club). |
| POST | `/clubs/:clubId/bookings/:bookingId/recurring-request/reject` | "No" → `PanelBooking` con `recurringRequest: 'rejected'`. La reserva de ese día sigue en pie. `NOT_PENDING` (409, también si el turno ya empezó). |
| GET | `/clubs/:clubId/alerts` | `{ burst: { count, since, bookings[PanelBooking] } | null, pendingApprovals, nextPendingAt }`. `nextPendingAt`: inicio de la pendiente futura más próxima (o null), para que el aviso lleve a ese día. `burst` aparece si entraron `burstThreshold` reservas web de números nuevos en `burstWindowMinutes` (y después del último "Está todo bien"). |
| POST | `/clubs/:clubId/alerts/burst/ack` | "Está todo bien": 204. Las reservas hasta ahora dejan de contar para la alerta. |
| PATCH | `/clubs/:clubId/customers/:customerId/trust` | Body `{ action: 'trust'|'block'|'reset' }` → `{ tier, strikes }`. `block` lo puede hacer cualquier encargado; `trust` y `reset` **solo el dueño** (`FORBIDDEN` 403). `reset` desbloquea o quita la confianza y deja sin efecto los "no vino" marcados hasta ahora. Queda registrado quién y cuándo. |
| PATCH | `/clubs/:clubId/settings/web-bookings` | **Solo dueño.** Body `WebBookingSettings` → `WebBookingSettings`. `BAD_LIMITS` (400) si el tope de nuevos supera al de conocidos. |

`PanelBooking = { id, courtId, startsAt, endsAt, status: 'confirmed'|'pending_approval'|'cancelled'|'no_show'|'completed', kind, source: 'web'|'manual'|'recurring', code, price, blockReason, recurringBookingId, customerTier: 'new'|'known'|'trusted'|null, approvedAt, startedAt: string|null, endedAt: string|null, cancelReason, submittedName, nameMismatch: boolean, recurringRequest: 'pending'|'approved'|'rejected'|null, customer: { id, name, phone, tier: 'new'|'known'|'trusted'|'blocked'|null, strikes: number|null } | null }`

- `customerTier`: nivel del cliente **cuando reservó** (solo reservas web). Lo usa la marca "Nuevo".
- `submittedName`: nombre que escribió quien reservó por la web. `nameMismatch: true` si no coincide con el que el club tiene para ese teléfono (posible reserva con el número de otro: ojo antes de marcar "no vino").
- Un turno web jugado cuenta para pasar a "conocido" recién 7 días después (plazo para marcar "no vino"); los que carga el club cuentan en el momento.
- `customer.tier` y `customer.strikes`: nivel y "no vino" vigentes **hoy**. Vienen en la agenda y en las respuestas de las acciones; en `alerts.burst.bookings` vienen en `null`.
- Los turnos `confirmed` pasan solos a `completed` cuando terminan (job cada 15 min). Las `pending_approval` que el club no aprobó se cancelan solas 2 h antes del turno.

`RecurringBookingView = { id, courtId, courtName, dayOfWeek, startMinute, durationMinutes, label, price, startsOn, endsOn, active, customer: { id, name, phone }, upcoming[{ startsAt, status: 'booked'|'skipped'|'conflict', bookingId, conflictId }] }`. `upcoming`: fechas futuras ya agendadas (`booked`), salteadas por el club (`skipped`) o sin agendar porque chocaban (`conflict`, con su `conflictId` para resolverlo).

`WebBookingSettings = { maxActiveNew (1 a 20), maxActiveKnown (1 a 50), requireApprovalForNew: boolean, burstThreshold (2 a 50), burstWindowMinutes (5 a 240), playersChooseCourt: boolean }`. En el PATCH, `playersChooseCourt` es opcional (si no viene, no cambia).

## Admin (`/admin/**`, backoffice del equipo)

Cookie propia `py_admin_session` (httpOnly, 8 h). La sesión del panel no sirve acá, ni al revés. **Login en dos pasos con 2FA obligatorio (TOTP):** la contraseña da un pase de 5 min (cookie `py_admin_2fa`, solo para `/admin/auth`) que no abre ninguna ruta; la sesión se da recién con el código de la app. La sesión lleva una versión: "Cerrar todas las sesiones" la invalida en todos los dispositivos. Leen todos los roles del equipo; **escribe solo `superadmin`** (403 `FORBIDDEN`). Toda escritura devuelve la ficha del club actualizada y queda en `admin_audit_log`.

| Método | Ruta | Notas |
|---|---|---|
| POST | `/admin/auth/login` | `{ email, password }` → `{ next: 'totp' \| 'setup' }` + cookie del pase (sin sesión). 5 por minuto. Un usuario de club recibe `BAD_CREDENTIALS`. |
| POST | `/admin/auth/2fa/setup` | Con el pase, si todavía no configuró la app → `{ secret (base32, para escribir a mano), otpauthUrl, qrSvg }`. Cada llamada genera un secreto nuevo. 409 `TWO_FACTOR_ALREADY_ENABLED`. |
| POST | `/admin/auth/2fa/confirm` | `{ code }` (6 dígitos de la app) → `{ user: AdminMe, backupCodes: string[10] }` + sesión. Los códigos de respaldo se muestran **una sola vez**. 409 `TWO_FACTOR_SETUP_REQUIRED` sin setup previo. |
| POST | `/admin/auth/2fa/verify` | `{ code }`: 6 dígitos de la app o un código de respaldo (`abcd-efgh`, se gasta) → `AdminMe` + sesión. 409 `TWO_FACTOR_SETUP_REQUIRED` si no configuró la app. |
| POST | `/admin/auth/sessions/revoke` | Sesión del admin. Cierra todas las sesiones de la persona (incluida esta). 204. |
| POST | `/admin/auth/logout` | 204. |
| GET | `/admin/auth/me` | `AdminMe = { id, name, email, platformRole }`. |

Errores del segundo paso: 401 `BAD_CODE` (código mal o ya usado: cada código de la app sirve una vez; se acepta el anterior y el siguiente, ±30 s), 401 `TWO_FACTOR_EXPIRED` (sin pase o vencido: volver a la contraseña), 429 `TOO_MANY_ATTEMPTS` (10 códigos mal en 15 min por persona). setup, confirm y verify: 5 por minuto. Perdió el celular y los códigos: `npm run admin:reset-2fa -- email` (en la API, con acceso a la base).
| GET | `/admin/stats/overview` · `/admin/system/checks` | Inicio del admin. |
| GET | `/admin/clubs?q&lifecycle&atRisk=true&page` | `{ items[ClubSummary], total, page, pageSize }`. `ClubSummary.ownerWithoutPassword`: algún dueño todavía no eligió su contraseña (el club está incompleto). |
| GET | `/admin/clubs/:id` | Ficha: datos, `notes` (internas), `owners[{ id, name, email, phone, hasPassword }]`, `courts` con su `schedule`, `onboarding` (incluye `owner_password`: "El dueño eligió su contraseña"). |
| POST | `/admin/clubs` | `{ id, name, slug, address, city, phone?, cancellationHours, notes?, owner?: Owner }`. `id` es un UUID que genera el formulario: repetir el alta con el mismo `id` no crea otro club. `SLUG_TAKEN` (409), `OWNER_PASSWORD` (contraseña de menos de 8) y `OWNER_EXISTS` (400). Queda en `onboarding`. Sin `password`, el dueño se crea sin contraseña y no entra hasta usar el link. |
| PUT | `/admin/clubs/:id` | Los mismos datos, sin `id` ni `owner`, más `reason`. |
| PATCH | `/admin/clubs/:id/lifecycle` | `{ lifecycle, reason }`. La baja es `churned`: no se borra nada. |
| POST | `/admin/clubs/:id/owners` | `Owner = { name, email, phone?, password? }`. `password` es opcional: sin ella, el dueño elige la suya con el link. Si el email ya tiene usuario, va sin `password`: se lo suma y conserva la suya (y su nombre). 409 `OWNER_ALREADY_IN_CLUB` si ya es dueño de ese club. |
| POST | `/admin/clubs/:id/owners/:userId/password-link` | Todo el equipo (superadmin, support, sales). `{ reason }` → `{ token, expiresAt, owner: { name, phone } }`. El admin arma el link `<panel>/clave/<token>` y lo manda por WhatsApp. Vence a las 72 h, sirve una vez y anula el anterior. Se audita (`password_link_created`) con el motivo y sin el link. 404 si ese usuario no es dueño de ese club. |
| POST | `/admin/clubs/:id/courts` | `{ id, name, description?, sportCode, slotMinutes, schedule[{ days, startMinute, endMinute, price }] }`. `SCHEDULE_OVERLAP`, `BAD_SCHEDULE` (400). |
| PUT | `/admin/clubs/:id/courts/:courtId` | Lo mismo, sin `id`, más `active` y `reason`. Reemplaza los horarios. `COURT_HAS_BOOKINGS` (409) al desactivar con turnos por jugar o turnos fijos. |

`days`: 0 = domingo. `endMinute` menor o igual que `startMinute` cruza la medianoche; 1440 = hasta las 00:00.

## Pendiente (siguiente etapa del MVP)

**Seguridad, señalado en la revisión del 2026-11-30:**
- Revocar la sesión al hacer logout (`session_version`) y bloqueo por cuenta en el login.
- Guardar el nombre ingresado en cada reserva (snapshot), así un tercero no puede atribuirle turnos a otro jugador con su teléfono.
- Verificar el teléfono (OTP o WhatsApp).
- CSP completa en los clientes.
- No loguear `/public/bookings/*` cuando se agregue el logging de requests.
- **Deploy:** la API tiene que quedar en el mismo dominio que el dashboard (`api.pelotaya.com.ar`, no `*.up.railway.app`), y hay que configurar `TRUST_PROXY_HOPS` según el hosting.

**Producto:**

- Equipo del club (invitar encargados).
- Aviso al club cuando entra una reserva.
