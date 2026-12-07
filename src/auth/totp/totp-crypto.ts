import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { env } from '@/config/env';

/** Clave de TOTP_ENCRYPTION_KEY (32 bytes). Si se rota, cada persona del equipo configura la app de nuevo. */
const key = () => Buffer.from(env().TOTP_ENCRYPTION_KEY, 'base64url');

/**
 * Cifra el secreto TOTP para guardarlo: "v1.iv.tag.datos" en base64url. Con la base sola no alcanza para generar
 * códigos. El id de la persona va como dato autenticado: copiar el secreto cifrado de otra persona no sirve.
 */
export function encryptSecret(secret: Buffer, userId: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  c.setAAD(Buffer.from(userId));
  const data = Buffer.concat([c.update(secret), c.final()]);
  return ['v1', iv, c.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

export function decryptSecret(stored: string, userId: string): Buffer {
  const [v, iv, tag, data] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('Secreto TOTP con formato desconocido');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
  d.setAAD(Buffer.from(userId));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]);
}

const BACKUP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // sin 0/o, 1/l/i
export const BACKUP_CODES = 10;

/** 10 códigos de respaldo "abcd-efgh" (~40 bits cada uno). Se muestran una sola vez. */
export function newBackupCodes(): string[] {
  return Array.from({ length: BACKUP_CODES }, () => {
    const s = [...randomBytes(8)].map((b) => BACKUP_ALPHABET[b % BACKUP_ALPHABET.length]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}

/** Normaliza lo que escribe la persona: sin espacios ni guiones, en minúscula. */
export const normalizeBackupCode = (code: string) => code.toLowerCase().replace(/[\s-]/g, '');

/** Hash con clave (HMAC): si se filtra la base, sin la clave no se pueden probar códigos offline. */
export const hashBackupCode = (code: string) =>
  createHmac('sha256', key())
    .update(`backup:${normalizeBackupCode(code)}`)
    .digest('base64url');
