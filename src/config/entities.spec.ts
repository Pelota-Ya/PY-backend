import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getMetadataArgsStorage } from 'typeorm';
import { ENTITIES } from './entities';
import { typeormOptions } from './typeorm-options';

/** Todos los archivos *.entity.ts de src, para detectar una entidad nueva que no se agregó a la lista. */
function entityFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
    f.isDirectory() ? entityFiles(join(dir, f.name)) : f.name.endsWith('.entity.ts') ? [join(dir, f.name)] : [],
  );
}

describe('ENTITIES', () => {
  it('incluye todas las clases @Entity de src', async () => {
    await Promise.all(entityFiles(join(__dirname, '..')).map((file) => import(file)));
    const declared = getMetadataArgsStorage()
      .tables.filter((t) => t.type === 'regular')
      .map((t) => t.target);
    expect(new Set(ENTITIES)).toEqual(new Set(declared));
  });

  it('la conexión usa las clases y no un patrón de archivos', () => {
    // Con un patrón, en Windows y abriendo la carpeta como "e:\…", Node carga dos veces cada entidad
    // y TypeORM falla con "Entity metadata for RecurringBooking#club was not found".
    const { entities } = typeormOptions('postgres://u:p@localhost:5432/db');
    expect(entities).toBe(ENTITIES);
    expect((entities as unknown[]).every((e) => typeof e === 'function')).toBe(true);
  });
});
