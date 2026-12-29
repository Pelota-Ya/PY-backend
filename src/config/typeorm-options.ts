import { join } from 'node:path';
import type { DataSourceOptions } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import { ENTITIES } from './entities';

/** Opciones compartidas por la app (TypeOrmModule) y la CLI de migraciones. Nunca synchronize. */
export function typeormOptions(databaseUrl: string): DataSourceOptions {
  return {
    type: 'postgres',
    url: databaseUrl,
    entities: ENTITIES,
    migrations: [join(__dirname, '..', '..', 'migrations', '*.{ts,js}')],
    namingStrategy: new SnakeNamingStrategy(),
    synchronize: false,
    migrationsRun: false,
    // Una transacción por migración: con 'all' (el default) TypeORM rechaza las que usan `transaction = false`.
    migrationsTransactionMode: 'each',
  };
}
