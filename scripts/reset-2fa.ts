/**
 * Salida de emergencia: alguien del equipo perdió el celular y los códigos de respaldo.
 * Borra su 2FA y cierra todas sus sesiones; en el próximo login configura la app de nuevo (QR).
 * Uso: npm run admin:reset-2fa -- persona@email.com
 * Lo corre quien tiene acceso a la base. Queda en la auditoría del admin.
 */
import 'reflect-metadata';
import { hostname, userInfo } from 'node:os';
import dataSource from '../src/config/data-source';
import { AdminAudit } from '../src/admin/admin-audit.entity';
import { User } from '../src/users/user.entity';

async function main() {
  const [email] = process.argv.slice(2);
  if (!email?.includes('@')) throw new Error('Uso: npm run admin:reset-2fa -- persona@email.com');
  await dataSource.initialize();
  await dataSource.transaction(async (em) => {
    const user = await em
      .getRepository(User)
      .createQueryBuilder('u')
      .where('lower(u.email) = lower(:email) AND u.platform_role IS NOT NULL', { email })
      .getOne();
    if (!user) throw new Error(`${email} no es del equipo de Pelota Ya.`);
    await em.update(
      User,
      { id: user.id },
      {
        totpSecret: null,
        totpEnabledAt: null,
        totpLastStep: null,
        totpBackupCodes: [],
        sessionVersion: () => 'session_version + 1',
      },
    );
    await em.insert(AdminAudit, {
      actorUserId: null,
      clubId: null,
      action: 'two_factor_reset',
      ip: null,
      // Quién lo corrió: no hay sesión del admin, queda el usuario y la máquina.
      detail: { email: user.email, by: 'script', osUser: userInfo().username, host: hostname() },
    });
  });
  console.log(`Listo: ${email} configura la app de nuevo en su próximo login. Sus sesiones abiertas se cerraron.`);
}

main()
  .catch((e: Error) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => dataSource.isInitialized && dataSource.destroy());
