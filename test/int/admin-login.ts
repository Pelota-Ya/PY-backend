import { DataSource } from 'typeorm';
import type request from 'supertest';
import { codeAt, stepAt } from '@/auth/totp/totp';
import { User } from '@/users/user.entity';

export const cookieOf = (r: request.Response, name: string) =>
  ((r.headers['set-cookie'] as unknown as string[] | undefined) ?? [])
    .find((c) => c.startsWith(`${name}=`))
    ?.split(';')[0] ?? '';

/** Base32 (RFC 4648) → bytes, para calcular códigos como la app. */
export function base32Decode(s: string): Buffer {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s) {
    value = (value << 5) | abc.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** El código que mostraría la app en un paso de 30 s (por defecto, el de ahora). */
export const appCode = (secret: string, step = stepAt(new Date())) => codeAt(base32Decode(secret), step);

/**
 * Login completo del admin para los tests: contraseña → configurar la app (primera vez) → sesión.
 * Devuelve la cookie de sesión y el secreto (para pedir códigos después).
 */
export async function adminLogin(http: () => request.Agent, email: string, password: string) {
  const login = await http().post('/admin/auth/login').send({ email, password });
  if (login.status !== 200) return { status: login.status, cookie: '', secret: '', step: 0, backupCodes: [] };
  const pending = cookieOf(login, 'py_admin_2fa');
  if (login.body.next !== 'setup') throw new Error('adminLogin: el usuario ya tenía 2FA; usá un usuario nuevo');
  const setup = await http().post('/admin/auth/2fa/setup').set('Cookie', pending);
  const secret = setup.body.secret as string;
  const step = stepAt(new Date());
  const done = await http()
    .post('/admin/auth/2fa/confirm')
    .set('Cookie', pending)
    .send({ code: appCode(secret, step) });
  return {
    status: done.status,
    cookie: cookieOf(done, 'py_admin_session'),
    secret,
    step,
    backupCodes: done.body.backupCodes as string[],
  };
}

/** Limpia el 2FA de usuarios de prueba (para reusar el mismo usuario). */
export const resetTotp = (ds: DataSource, ids: string[]) =>
  Promise.all(
    ids.map((id) =>
      ds
        .getRepository(User)
        .update({ id }, { totpSecret: null, totpEnabledAt: null, totpLastStep: null, totpBackupCodes: [] }),
    ),
  );
