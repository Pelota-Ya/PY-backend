---
name: tests-jest
description: Escribe tests Jest para pelota-ya-api con enfoque TDD (rojo → verde → refactor) — unitarios de lógica pura, de services con repos mockeados y de integración contra Postgres real. Usar al implementar lógica de negocio, al arreglar un bug, o cuando el usuario pide tests o cobertura.
argument-hint: [módulo o comportamiento]
---

# Tests — $ARGUMENTS

Inspirado en *test-driven-development* (Superpowers): **primero el test que falla, después el código.**

## Ciclo
1. **Rojo:** escribir el test del comportamiento (nombre en español que describe la regla de negocio). Correrlo y verlo fallar por la razón esperada.
2. **Verde:** el mínimo código para pasar.
3. **Refactor:** limpiar con los tests verdes.

## Tres niveles
| Nivel | Qué | Cómo | Dónde |
|---|---|---|---|
| Puro | `availability/core`, precios, normalización de teléfono, fechas | Sin Nest, sin DB, `it.each` con tablas de casos | `<mod>/tests/*.spec.ts` |
| Service | reglas que orquestan repos | `Test.createTestingModule` + repos mock (`getRepositoryToken`) | `<mod>/tests/*.service.spec.ts` |
| Integración | constraints SQL, concurrencia, migraciones, endpoints | Postgres en docker, `supertest`, DB limpia por suite | `test/int/*.int-spec.ts` |

La constraint anti-solapamiento y la concurrencia **solo** se prueban en integración (mocks no sirven ahí).

## Estilo
```ts
describe('buildSlots', () => {
  it.each([
    ['cancha 60 min, franja 18–23', rule('18:00','23:00'), 60, ['18:00','19:00','20:00','21:00','22:00']],
    ['cancha 90 min, franja 18–23', rule('18:00','23:00'), 90, ['18:00','19:30','21:00']],
    ['franja que cruza medianoche', rule('22:00','02:00'), 60, ['22:00','23:00','00:00','01:00']],
  ])('%s', (_, r, minutes, expected) => {
    expect(buildSlots([r], day('2026-12-02'), TZ, minutes, NOW).map(localHHmm)).toEqual(expected);
  });
});
```
- Reloj inyectado (`now` como parámetro o `jest.useFakeTimers().setSystemTime`). Nunca depender de la hora real.
- Factories de datos (`makeClub()`, `makeCourt()`), no fixtures gigantes.
- Un `expect` principal por test; el nombre dice la regla: `'no permite reservar a menos de 30 minutos del inicio'`.
- No testear detalles de implementación (que se llamó X método) salvo efectos importantes (se envió la notificación).

## Antes de terminar
`npm test` y `npm run test:int` verdes. Si un test viejo se rompe, entender por qué antes de "actualizarlo".
