import type { NextFunction, Request, Response } from 'express';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Defensa CSRF: toda request que modifica algo y viene de un navegador (trae Origin) tiene que venir de un
 * origen permitido. SameSite=Lax no alcanza si la API y otros subdominios comparten el dominio registrable.
 * Sin Origin (curl, server-to-server) se deja pasar: esas requests no llevan la cookie de un usuario ajeno.
 */
export function originCheck(allowed: string[]) {
  const set = new Set(allowed);
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (SAFE.has(req.method) || !origin || set.has(origin)) return next();
    res.status(403).json({ statusCode: 403, code: 'BAD_ORIGIN', message: 'Origen no permitido.' });
  };
}
