# CLAUDE.md — pelota-ya-api

Backend único de Pelota Ya. Fuente de verdad de clubes, canchas, franjas, reservas y turnos fijos. Leer también el `CLAUDE.md` de la raíz del workspace.

> Boilerplate del MVP creado el 2026-11-30: auth del panel, rutas públicas de reserva, agenda, reservas manuales y bloqueos, turnos fijos (job), seed de Club Los Aromos. Pendiente: ver "Pendiente" en docs/contrato-api.md.

## Stack
- NestJS (última mayor estable) + TypeScript estricto (`strict: true`).
- TypeORM 0.3 + PostgreSQL 16 (extensión `btree_gist` para la constraint anti-solapamiento).
- Auth: `@nestjs/jwt` + cookie `httpOnly` `py_session` (sin Passport). Guards globales: Throttler → `JwtAuthGuard`. bcryptjs (12 rounds). La cuenta del jugador es opcional (`src/public/player`: cookie `py_player_session`, audiencia propia, validada en su controller; `bookings.player_id` guarda los turnos de "Mis turnos").
- Validación: `class-validator` + `class-transformer`, `ValidationPipe` global con `whitelist: true, forbidNonWhitelisted: true, transform: true` (**no se relaja nunca**).
- Fechas: `date-fns` + `@date-fns/tz` (`TZDate`). Helpers en `src/availability/core/local-time.ts`; nunca aritmética manual de offsets.
- Teléfonos: `libphonenumber-js`. Jobs: `@nestjs/schedule`. Seguridad: `helmet`, `@nestjs/throttler`.
- Tests: Jest + `@nestjs/testing`; integración contra Postgres real en docker (no sqlite: la constraint de solapamiento es específica de Postgres).

## Estructura (modular por dominio)
```
src/
├── auth/              login, JWT, guards globales (JwtAuthGuard → ClubAccessGuard → RolesGuard), @Public, @Roles
├── users/             encargados/dueños
├── clubs/             club, slug, configuración (timezone, cancellationHours, bookingWindowDays)
├── club-members/      usuario ↔ club con rol owner/staff
├── sports/            catálogo (seed)
├── courts/            canchas
├── price-rules/       franjas horarias + precio
├── availability/      cálculo de slots (puro, sin I/O en el núcleo → fácil de testear)
├── bookings/          reservas y bloqueos; captura 23P01 → 409 SLOT_TAKEN
├── recurring-bookings/ turnos fijos + job de materialización
├── customers/         jugadores sin cuenta (teléfono E.164)
├── public/            controllers /public/** (perfil del club, disponibilidad, crear/cancelar reserva)
├── notifications/     aviso al club de nueva reserva (email/WhatsApp link en MVP)
├── admin/             rutas /admin/** para pelota-ya-admin (backoffice del equipo): PlatformRoleGuard,
│                      @PlatformRoles, AdminAuditInterceptor, submódulos clubs/support/audit/system/stats.
│                      Ver pelota-ya-admin/FUNCIONALIDADES.md ("Qué necesita la API")
├── common/            filtros de error, interceptores, BaseEntity, utils de tiempo
└── config/            datasource TypeORM, validación de env (falla al arrancar si falta una variable)
migrations/
docs/contrato-api.md   contrato vigente (lo mantiene la skill /contrato-api)
```
Patrón: Controller (HTTP fino) → Service (lógica) → Repository TypeORM. La lógica de disponibilidad y precios vive en **funciones puras** (`availability/core/*.ts`) que reciben datos y devuelven slots: se testean sin base.

Tests en `<módulo>/tests/*.spec.ts`.

## Comandos
```bash
nvm use 24
cp .env.example .env         # completar JWT_SECRET y SEED_OWNER_PASSWORD
npm run db:up                # Postgres 16 en docker, puerto 5434
npm run migration:run
npm run seed                 # Club Los Aromos + lucia@losaromos.com
npm run start:dev            # http://localhost:3001
npm test                     # unitarios (núcleo de disponibilidad, teléfonos, turnos fijos)
npm run test:int             # integración contra Postgres (solapamientos, concurrencia)
npm run build && npm run start:prod
npm run seed:e2e -- <archivo>  # Club E2E para las pruebas Playwright de los fronts (solo base local o de CI)
```

Puertos del workspace: frontend 3000 · api 3001 · dashboard 3002 · admin 3003.

## Reglas específicas
- **Multi-club:** toda ruta del panel lleva `:clubId` y pasa por `ClubAccessGuard` (verifica membresía). Ninguna query del panel sin `clubId`.
- **Dos mundos de auth que no se mezclan:** rutas de club (`/clubs/:clubId/**`, `ClubAccessGuard`, roles `owner`/`staff`) y rutas de plataforma (`/admin/**`, `PlatformRoleGuard`, `users.platform_role` = `superadmin`/`support`/`sales`, 2FA obligatorio). Un encargado de club jamás llega a `/admin`; toda escritura en `/admin` queda en `admin_audit_log`.
- **Rutas públicas** solo en `src/public/`, todas con `@Public()` y throttling. Nunca devuelven datos personales de terceros.
- Errores con `{ statusCode, code, message, details? }` (message en español para mostrar; `details` solo cuando el cliente necesita datos para resolverlo).
- Dinero en enteros (pesos, sin centavos).
- Nunca `synchronize: true` fuera de tests. Toda migración tiene `down`.
- **Entidad nueva → agregarla a `src/config/entities.ts`** (lo verifica `entities.spec.ts`). TypeORM recibe las clases, nunca un patrón `**/*.entity.ts`: con un patrón, en Windows con la carpeta abierta como `e:\…`, cada entidad se carga dos veces y falla con "Entity metadata for X#y was not found".
- Variables de entorno validadas al arrancar; sin defaults para secretos.

## Skills de este repo
`/nest-modulo` · `/migracion-typeorm` · `/disponibilidad` · `/endpoint-seguro` · `/tests-jest` · `/mercado-pago` (fase 2). Compartidas en la raíz: `dominio-reservas`, `contrato-api`, `debug-sistematico`.
