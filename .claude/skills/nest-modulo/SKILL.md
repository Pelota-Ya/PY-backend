---
name: nest-modulo
description: Crea o extiende un módulo de dominio de NestJS en cancha-ya-api (entity, DTOs, service, controller, tests) siguiendo las convenciones del proyecto. Usar al agregar un recurso nuevo (canchas, franjas, turnos fijos, clientes…) o al sumar endpoints a un módulo existente.
argument-hint: [nombre-del-modulo]
---

# Módulo NestJS — $ARGUMENTS

## Estructura
```
src/<modulo>/
├── <modulo>.module.ts
├── <modulo>.controller.ts        # HTTP fino: valida, delega, mapea
├── <modulo>.service.ts           # lógica + repositorio
├── entities/<entidad>.entity.ts
├── dto/create-<x>.dto.ts · update-<x>.dto.ts · <x>-response.dto.ts
└── tests/<modulo>.service.spec.ts · <modulo>.controller.spec.ts
```
Si el service pasa ~300 líneas, extraer colaboradores (`<Modulo>QueryService`, `<Modulo>PolicyService`).

## Entity
```ts
@Entity('courts')
export class Court extends BaseEntity {           // id uuid, createdAt, updatedAt
  @Column() name: string;
  @Column({ name: 'slot_minutes', type: 'int' }) slotMinutes: number;
  @ManyToOne(() => Club, { nullable: false, onDelete: 'CASCADE' }) @JoinColumn({ name: 'club_id' }) club: Club;
  @Column({ name: 'club_id' }) clubId: string;     // FK explícita para filtrar sin join
  @Column({ default: true }) active: boolean;
}
```
- Tablas y columnas `snake_case` en inglés; propiedades `camelCase`.
- Toda entidad del panel tiene `clubId` (directo o vía relación obligatoria).
- Fechas `timestamptz`. Dinero `int`.

## DTOs
- `class-validator` con mensajes en español: `@IsInt({ message: 'La duración debe ser un número entero' })`.
- `UpdateXDto extends PartialType(CreateXDto)`.
- Response DTO explícito: nunca devolver la entity cruda (evita filtrar campos internos).

## Controller
```ts
@Controller('clubs/:clubId/courts')
@UseGuards(ClubAccessGuard)
export class CourtsController {
  @Get() list(@Param('clubId', ParseUUIDPipe) clubId: string) { … }
  @Post() @Roles(ClubRole.OWNER) create(@Param('clubId', ParseUUIDPipe) clubId: string, @Body() dto: CreateCourtDto) { … }
}
```
- El `clubId` viene de la ruta y lo valida el guard; el service **siempre** filtra por él (`where: { id, clubId }`).
- Not found → `NotFoundException` con `code` estable.

## Tests (obligatorios)
- Service: casos felices + validaciones de negocio + aislamiento de club (`id` de otro club → 404).
- Controller: que aplica guards/roles correctos.

## Al terminar
- Registrar el módulo en `AppModule`, crear migración (`/migracion-typeorm`), actualizar `docs/contrato-api.md`, correr `npm run lint && npm test && npm run build`.
