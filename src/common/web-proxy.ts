import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { hashToken } from './tokens';

/**
 * La cuenta del jugador entra por el servidor de la web (`/api/player` de pelota-ya-frontend), así que la conexión
 * llega con la IP de Vercel y todos compartirían el límite de pedidos. La web manda la IP real junto con un secreto:
 * solo con el secreto correcto se le cree. Sin esos headers el pedido sigue igual.
 */
export function webProxyIp(secret: string | undefined) {
  const expected = secret && hashToken(secret);
  return (req: Request, res: Response, next: NextFunction) => {
    const sent = req.headers['x-web-proxy-secret'];
    if (!expected || sent === undefined) return next();
    if (hashToken(String(sent)) !== expected) {
      // Corta en vez de seguir: un secreto mal cargado dejaría a todos los jugadores con un solo límite, sin avisar.
      res.status(403).json({ statusCode: 403, code: 'BAD_WEB_PROXY', message: 'No pudimos procesar el pedido.' });
      return;
    }
    const ip = String(req.headers['x-web-client-ip'] ?? '');
    if (isIP(ip)) Object.defineProperty(req, 'ip', { value: ip, configurable: true });
    next();
  };
}
