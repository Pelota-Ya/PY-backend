// DataSource para la CLI de TypeORM (npm run migration:run) y los scripts.
import 'dotenv/config';
import { DataSource } from 'typeorm';
import { typeormOptions } from './typeorm-options';

if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL en .env');

export default new DataSource(typeormOptions(process.env.DATABASE_URL));
