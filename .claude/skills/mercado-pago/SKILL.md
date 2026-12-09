---
name: mercado-pago
description: Integra señas/pagos con Mercado Pago en pelota-ya-api (fase 2) — preferencias de pago, webhooks idempotentes, reservas en estado pending_payment con expiración y reembolsos. Usar solo cuando se trabaje explícitamente en pagos, señas o Mercado Pago.
---

# Mercado Pago (fase 2 — señas)

No está en el MVP. Usar solo si el usuario lo pide explícitamente. Usar el MCP `context7` para consultar la documentación vigente del SDK `mercadopago` antes de escribir código (la API cambia).

## Flujo de seña
1. Jugador elige slot → API crea `Booking` en `status='pending_payment'` con `expiresAt = now + 10 min` (la constraint ya la cuenta como ocupada, así nadie más la toma mientras paga).
2. API crea preferencia de pago (monto = `club.depositPercent` del precio o monto fijo), con `external_reference = booking.id` y `notification_url` al webhook.
3. Jugador paga en Mercado Pago → vuelve a `/<slug>/reserva/<token>`.
4. **Webhook** `POST /public/webhooks/mercadopago`:
   - Verificar firma (`x-signature`, secreto por env).
   - **Re-consultar el pago a la API de MP** por id (nunca confiar en el body).
   - Idempotencia: tabla `payments` con `mp_payment_id` único; si ya se procesó, 200 y salir.
   - `approved` → `booking.status='confirmed'`, `payment.status='approved'`. `rejected` → liberar.
5. Job cada minuto: `pending_payment` vencidas → `cancelled` (libera el slot).

## Cuentas
Cada club cobra **a su propia cuenta** de MP (OAuth / credenciales del club, guardadas cifradas). Pelota Ya no intermedia plata en el MVP de pagos (evita temas fiscales).

## Tests
Webhook duplicado, webhook con firma inválida, pago aprobado después de la expiración (→ si el slot sigue libre se confirma, si no, reembolso + aviso), montos en enteros.

Revisar siempre con el subagente `security-reviewer` antes del PR.
