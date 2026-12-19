import { createPublicKey, type JsonWebKey } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiError } from '@/common/api-error';
import { env } from '@/config/env';

export const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const TIMEOUT_MS = 3000;
const DAY = 24 * 3600_000;
const MINUTE = 60_000;

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
}

const badToken = () =>
  new ApiError(HttpStatus.UNAUTHORIZED, 'GOOGLE_LOGIN_FAILED', 'No pudimos entrar con Google. Probá de nuevo.');
const unavailable = () =>
  new ApiError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'GOOGLE_UNAVAILABLE',
    'Ahora no se puede entrar con Google. Probá en un rato o usá tu email.',
  );

/** Verifica la credencial que devuelve el botón "Continuar con Google" (ID token firmado por Google para nuestra app). */
@Injectable()
export class GoogleTokenService {
  private readonly logger = new Logger(GoogleTokenService.name);
  private keys = new Map<string, string>();
  private fetchedAt = 0;

  constructor(private readonly jwt: JwtService) {}

  async verify(credential: string): Promise<GoogleIdentity> {
    const audience = env().GOOGLE_CLIENT_ID;
    if (!audience) {
      this.logger.error('Falta GOOGLE_CLIENT_ID: no se puede entrar con Google.');
      throw unavailable();
    }
    const secret = await this.publicKey(this.keyId(credential));

    const claims = await this.jwt
      .verifyAsync<{ sub?: string; email?: string; email_verified?: boolean; name?: string }>(credential, {
        secret,
        algorithms: ['RS256'],
        audience,
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
      })
      .catch(() => {
        throw badToken();
      });
    // Sin email verificado, alguien podría quedarse con la cuenta de otro.
    if (!claims.sub || !claims.email || claims.email_verified !== true) throw badToken();
    return { sub: claims.sub, email: claims.email.toLowerCase(), name: claims.name ?? '' };
  }

  private keyId(credential: string): string {
    let kid: unknown;
    try {
      kid = this.jwt.decode<{ header?: { kid?: unknown } } | null>(credential, { complete: true })?.header?.kid;
    } catch {
      // decode tira error si el contenido no es JSON: queda sin kid y se rechaza abajo.
    }
    if (typeof kid !== 'string') throw badToken();
    return kid;
  }

  /** Google rota las claves: se releen una vez por día, o si aparece una nueva (a lo sumo una vez por minuto). */
  private async publicKey(kid: string): Promise<string> {
    if (Date.now() - this.fetchedAt > (this.keys.has(kid) ? DAY : MINUTE)) {
      try {
        const res = await fetch(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { keys } = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
        this.keys = new Map(
          keys.map((k) => [
            k.kid,
            createPublicKey({ key: k, format: 'jwk' }).export({ type: 'spki', format: 'pem' }).toString(),
          ]),
        );
        this.fetchedAt = Date.now();
      } catch (e) {
        this.logger.warn(`No pudimos leer las claves de Google: ${(e as Error).message}`);
        if (!this.keys.has(kid)) throw unavailable();
      }
    }
    const key = this.keys.get(kid);
    if (!key) throw badToken();
    return key;
  }
}
