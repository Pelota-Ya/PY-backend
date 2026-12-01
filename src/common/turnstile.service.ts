import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { env } from '@/config/env';
import { ApiError } from './api-error';

export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 3000;

export const captchaFailed = () =>
  new ApiError(HttpStatus.BAD_REQUEST, 'CAPTCHA_FAILED', 'No pudimos verificar que no seas un robot. Probá de nuevo.');

/**
 * Verifica el token del captcha invisible de Cloudflare Turnstile.
 *
 * Fail-open SOLO si Cloudflare no responde (timeout, red, 5xx): una caída de Cloudflare no puede dejar a todos los
 * clubes sin reservas web, y los topes por nivel de confianza siguen frenando el abuso. Un token inválido, vencido o
 * reusado se rechaza siempre.
 */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);

  async verify(token: string | undefined, ip?: string): Promise<void> {
    if (!token) throw captchaFailed();

    const body = new URLSearchParams({ secret: env().TURNSTILE_SECRET_KEY, response: token });
    if (ip) body.set('remoteip', ip);

    let res: Response;
    try {
      res = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      this.logger.warn(`Turnstile no respondió (${(e as Error).name}): se acepta la reserva sin captcha.`);
      return;
    }
    if (res.status >= 500) {
      this.logger.warn(`Turnstile respondió ${res.status}: se acepta la reserva sin captcha.`);
      return;
    }

    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      hostname?: string;
      'error-codes'?: string[];
    };
    if (data.success === true) {
      // Un token emitido en OTRO sitio con nuestra site key no sirve. En producción la lista es obligatoria (env.ts).
      const allowed = env().TURNSTILE_ALLOWED_HOSTNAMES;
      if (allowed.length && !allowed.includes((data.hostname ?? '').toLowerCase())) {
        this.logger.warn(`Captcha resuelto en un dominio no permitido: ${data.hostname ?? '(sin dominio)'}`);
        throw captchaFailed();
      }
      return;
    }

    const codes = data['error-codes'] ?? [];
    // Clave secreta mal configurada: es un problema nuestro, no del jugador. Que se vea en los logs.
    if (codes.some((c) => c.includes('secret'))) this.logger.error(`Turnstile mal configurado: ${codes.join(', ')}`);
    throw captchaFailed();
  }
}
