import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** TOTP estándar (RFC 6238): SHA-1, 6 dígitos, pasos de 30 s. Es lo que entienden todas las apps de autenticación. */
export const STEP_SECONDS = 30;
const DIGITS = 6;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Secreto nuevo: 20 bytes al azar (160 bits, lo que recomienda el RFC para SHA-1). */
export const newSecret = (): Buffer => randomBytes(20);

/** Paso de tiempo actual (cuántos bloques de 30 s pasaron desde 1970). */
export const stepAt = (date: Date): number => Math.floor(date.getTime() / 1000 / STEP_SECONDS);

/** El código de 6 dígitos de un paso. */
export function codeAt(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(counter).digest();
  const offset = h[h.length - 1] & 0xf;
  const n = h.readUInt32BE(offset) & 0x7fffffff;
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * Paso en el que vale `code` (el actual, el anterior o el siguiente, por relojes desfasados), o null. Solo pasos
 * posteriores a `lastStep`: un código ya usado no sirve otra vez aunque siga en su ventana.
 */
export function verify(secret: Buffer, code: string, now: Date, lastStep: number | null): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = stepAt(now);
  for (const step of [current - 1, current, current + 1]) {
    if (lastStep !== null && step <= lastStep) continue;
    if (timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code))) return step;
  }
  return null;
}

/** Lo que va en el QR: la app lo lee y queda configurada con el nombre "Pelota Ya Admin (email)". */
export function otpauthUrl(secret: Buffer, email: string): string {
  const issuer = 'Pelota Ya Admin';
  const label = encodeURIComponent(`${issuer}:${email}`);
  const q = new URLSearchParams({ secret: base32Encode(secret), issuer, algorithm: 'SHA1', digits: '6', period: '30' });
  return `otpauth://totp/${label}?${q.toString()}`;
}
