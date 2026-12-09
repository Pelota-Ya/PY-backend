---
name: endpoint-seguro
description: Checklist y patrones para que cada endpoint de pelota-ya-api tenga la auth, el aislamiento entre clubes, la validación y el rate limiting correctos. Usar al crear o modificar cualquier controller, guard, decorator de auth, ruta pública o configuración de main.ts.
---

# Endpoint seguro

**Auth y validación global son zona sensible: avisar al usuario antes de cambiar guards globales, `main.ts` o la estrategia JWT.**

## Modelo de acceso
| Tipo | Ruta | Guard | Quién |
|---|---|---|---|
| Público | `/public/**` | `@Public()` + `@Throttle` | Jugador sin cuenta |
| Panel | `/clubs/:clubId/**` | `JwtAuthGuard` → `ClubAccessGuard` → `RolesGuard` | Miembros del club |
| Cuenta | `/auth/**`, `/me` | JWT (login es público con throttle fuerte) | Encargado |

- **Default-deny:** guards globales; una ruta es pública solo con `@Public()` explícito y solo dentro de `src/public/` o `auth/login`.
- `ClubAccessGuard`: lee `:clubId` de la ruta, verifica `club_members` del usuario y deja `req.clubMember` (con rol). Sin membresía → **404** (no revelar que el club existe).
- `@Roles(ClubRole.OWNER)` para configuración (canchas, franjas, precios, miembros). `staff` opera agenda, reservas y turnos fijos.
- Test de **mapa de acceso** (`auth/tests/access-map.spec.ts`): lista cada ruta con quién puede entrar. Si abrís o cerrás una ruta, ese test debe fallar y se actualiza en el mismo PR.

## main.ts (configuración fija)
```ts
app.use(helmet());
app.enableCors({ origin: [env.FRONTEND_URL, env.DASHBOARD_URL], credentials: true });
app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
app.useGlobalFilters(new ApiExceptionFilter()); // { statusCode, code, message }
```

## JWT del panel
- Secreto por env **obligatorio** (validación de env al boot; sin fallback).
- Access token corto (15 min) + refresh (7–30 días) en cookies `httpOnly; Secure; SameSite=Lax`. Nada en `localStorage`.
- `JwtStrategy.validate` relee el usuario y verifica que siga activo.
- Contraseñas: bcrypt 12 rounds. Login: throttle 5/min por IP+email, mensaje genérico ("Email o contraseña incorrectos").

## Rutas públicas
- Throttle por IP (ej. 30/min lectura, 5/min creación) + tope por teléfono.
- Respuestas sin datos personales de otros. El `manageToken` se compara con `timingSafeEqual`.
- Validar `slug` con regex (`^[a-z0-9-]{3,60}$`).

## Checklist por endpoint
- [ ] ¿Público a propósito? ¿Dentro de `src/public/`?
- [ ] Filtra por `clubId` en **todas** las queries.
- [ ] DTO con validaciones y mensajes en español; `ParseUUIDPipe` en ids.
- [ ] Rol mínimo correcto.
- [ ] No loguea teléfonos completos, tokens ni contraseñas.
- [ ] Test del caso "usuario de otro club" → 404.
- [ ] Mapa de acceso actualizado.
