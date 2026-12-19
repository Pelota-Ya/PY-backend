import type { CookieOptions, Response } from 'express';
import { env } from '@/config/env';
import { ADMIN_SESSION_COOKIE, SESSION_COOKIE } from './auth.types';

/**
 * Cookie con el token: sin domain, así queda solo en el host que respondió. La del panel y la del admin, en el de la API;
 * la del jugador, en el de la web, que le pasa los pedidos de cuenta a la API (`/api/player`).
 */
export const sessionCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: env().NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
});

/**
 * Cookie sin token que solo avisa "hay sesión". Se comparte con los subdominios (COOKIE_DOMAIN) porque los middlewares
 * de Next del panel y del admin, en panel./admin., no ven las cookies de api. La sesión la valida siempre la API.
 */
const markerCookieOptions = (): CookieOptions => ({ ...sessionCookieOptions(), domain: env().COOKIE_DOMAIN });

/** Pares token → aviso: py_session → py_panel (panel del club), py_admin_session → py_admin (backoffice). */
export const SESSION_MARKERS = { [SESSION_COOKIE]: 'py_panel', [ADMIN_SESSION_COOKIE]: 'py_admin' } as const;
type SessionCookie = keyof typeof SESSION_MARKERS;

export function setSession(res: Response, name: SessionCookie, token: string, maxAge: number) {
  res.cookie(name, token, { ...sessionCookieOptions(), maxAge });
  res.cookie(SESSION_MARKERS[name], '1', { ...markerCookieOptions(), maxAge });
}

export function clearSession(res: Response, name: SessionCookie) {
  res.clearCookie(name, sessionCookieOptions());
  res.clearCookie(SESSION_MARKERS[name], markerCookieOptions());
}
