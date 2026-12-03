/**
 * Crea un usuario del equipo para cancha-ya-admin, o cambia el rol de uno que ya es del equipo.
 * Si el email es de un usuario de club, se le pone una contraseña nueva: la anterior pudo haberla visto otro.
 * Uso: npm run admin:create -- tu@email.com "Tu nombre" [superadmin|support|sales]
 * La contraseña se escribe en la terminal: no queda en el historial ni en ningún archivo.
 */
import 'reflect-metadata';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import * as bcrypt from 'bcryptjs';
import dataSource from '../src/config/data-source';
import { type PlatformRole, User } from '../src/users/user.entity';

const ROLES: PlatformRole[] = ['superadmin', 'support', 'sales'];

function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const silent = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input: process.stdin, output: silent, terminal: process.stdin.isTTY });
  return new Promise((resolve) =>
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    }),
  );
}

async function main() {
  const [email, name, role = 'superadmin'] = process.argv.slice(2);
  if (!email?.includes('@') || !name || !ROLES.includes(role as PlatformRole)) {
    throw new Error(`Uso: npm run admin:create -- tu@email.com "Tu nombre" [${ROLES.join('|')}]`);
  }
  await dataSource.initialize();
  const users = dataSource.getRepository(User);
  const platformRole = role as PlatformRole;
  const existing = await users.createQueryBuilder('u').where('lower(u.email) = lower(:email)', { email }).getOne();
  if (existing?.platformRole) {
    await users.update({ id: existing.id }, { platformRole });
    console.log(`${existing.email} ya era del equipo: ahora es ${role}, con su contraseña de siempre.`);
    return;
  }
  const password = await askHidden('Contraseña (12 caracteres o más, no se ve al escribir): ');
  if (password.length < 12) throw new Error('La contraseña necesita al menos 12 caracteres.');
  const passwordHash = await bcrypt.hash(password, 12);
  if (existing) await users.update({ id: existing.id }, { platformRole, passwordHash });
  else await users.save(users.create({ email: email.toLowerCase(), name, platformRole, passwordHash }));
  console.log(`Listo: ${email} es ${role}. Entrá en http://localhost:3003`);
}

main()
  .catch((e: Error) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => dataSource.isInitialized && dataSource.destroy());
