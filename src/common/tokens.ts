import { createHash, randomBytes } from 'node:crypto';

/** Forma de un token de gestión: lo que no la cumple ni se busca. */
export const MANAGE_TOKEN = /^[A-Za-z0-9_-]{40,60}$/;

/** Token de gestión de una reserva (link para ver/cancelar sin cuenta). Se guarda solo su hash. */
export function generateManageToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I

/** Código corto para decir por teléfono: "LA-4F2K" (prefijo = iniciales del club). */
export function generateBookingCode(clubName: string): string {
  const prefix =
    clubName
      .replace(/^club\s+/i, '')
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .toUpperCase()
      .replace(/[^A-Z]/g, '')
      .slice(0, 3) || 'CY';
  const bytes = randomBytes(4);
  const suffix = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${prefix}-${suffix}`;
}
