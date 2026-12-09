import { createHash, randomBytes } from 'node:crypto';

/** Cuánto vive el link para elegir la contraseña. Sirve una sola vez. */
export const LINK_HOURS = 72;

/** 32 bytes en base64url: siempre 43 caracteres. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** En la base va solo el hash: con la base filtrada no se puede usar ningún link. */
export const hashLinkToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Corta antes de ir a la base lo que no puede ser un link nuestro. */
export const isLinkTokenShaped = (token: string) => TOKEN_SHAPE.test(token);

export function newLinkToken(now: Date) {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashLinkToken(token), expiresAt: new Date(now.getTime() + LINK_HOURS * 3_600_000) };
}
