import { z } from 'zod';

/** Claves secretas de prueba publicadas por Cloudflare (1x…, 2x…, 3x… + 31 ceros + AA): aprueban cualquier token. */
export const TURNSTILE_TEST_SECRET = /^[123]x0{31}AA$/;

/** Una variable que quedó vacía en el .env (`BILLING_ALIAS=`) cuenta como no cargada. */
const blankable = <T extends z.ZodTypeAny>(t: T) => z.preprocess((v) => (v === '' ? undefined : v), t.optional());

/** Variables de entorno validadas al arrancar. Sin defaults para secretos: si falta algo, la API no levanta. */
const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3001),
    DATABASE_URL: z.string().url(),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET tiene que tener al menos 32 caracteres'),
    /** Cifra los secretos del 2FA del admin. 32 bytes en base64url. Si se cambia, cada uno configura la app de nuevo. */
    TOTP_ENCRYPTION_KEY: z
      .string()
      .refine((s) => /^[A-Za-z0-9_-]+$/.test(s) && Buffer.from(s, 'base64url').length === 32, {
        message: 'TOTP_ENCRYPTION_KEY tiene que ser de 32 bytes en base64url (ver .env.example)',
      }),
    CORS_ORIGINS: z
      .string()
      .min(1)
      .transform((s) => s.split(',').map((o) => o.trim())),
    /**
     * Dominio de la cookie de aviso de sesión (py_panel / py_admin, sin token) para que el panel y el admin, en otros
     * subdominios, la vean en su middleware. El token no se comparte. Vacío en local. Obligatorio en producción.
     */
    COOKIE_DOMAIN: z
      .string()
      .regex(/^\.?([a-z0-9-]+\.)+[a-z]{2,}$/, 'COOKIE_DOMAIN tiene que ser un dominio, ej. .pelotaya.com.ar')
      .optional(),
    /** Proxies delante de la API (balanceador del hosting). 0 en local. Nunca true: permitiría falsificar X-Forwarded-For. */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    /**
     * Secreto compartido con la web del jugador (mismo valor en los dos): con él la API le cree la IP real del jugador
     * en la cuenta, que entra por el servidor de la web. Opcional en local, obligatorio en producción.
     */
    WEB_PROXY_SECRET: blankable(z.string().min(32, 'WEB_PROXY_SECRET tiene que tener al menos 32 caracteres')),
    /** Clave secreta de Cloudflare Turnstile (captcha al reservar). En local/CI, la clave de prueba de .env.example. */
    TURNSTILE_SECRET_KEY: z.string().min(1, 'Falta TURNSTILE_SECRET_KEY (ver .env.example)'),
    /** Dominios desde los que se aceptan captchas (ej. pelotaya.com.ar). Obligatorio en producción. */
    TURNSTILE_ALLOWED_HOSTNAMES: z
      .string()
      .optional()
      .transform((s) =>
        s
          ? s
              .split(',')
              .map((h) => h.trim().toLowerCase())
              .filter(Boolean)
          : [],
      ),
    /** Id de cliente de Google ("Continuar con Google" del jugador). Sin él, se entra solo con email. */
    GOOGLE_CLIENT_ID: blankable(
      z
        .string()
        .regex(/\.apps\.googleusercontent\.com$/, 'GOOGLE_CLIENT_ID tiene que terminar en .apps.googleusercontent.com'),
    ),
    /**
     * Cómo le cobramos al club la suscripción (lo ve el dueño en "Mi plan"). Todas opcionales: lo que falte no se muestra.
     * shortcut: precio único para todos los clubes, mover a la base cuando haya planes distintos.
     */
    // Solo números: "25.000" no se lee como 25.
    BILLING_PRICE: blankable(
      z
        .string()
        .regex(/^[1-9]\d*$/, 'BILLING_PRICE va en pesos, solo números (ej. 25000)')
        .transform(Number),
    ),
    BILLING_ALIAS: blankable(z.string().trim().min(6).max(20)),
    BILLING_CBU: blankable(z.string().regex(/^\d{22}$/, 'BILLING_CBU tiene que tener 22 números')),
    BILLING_HOLDER: blankable(z.string().trim().min(2).max(80)),
    BILLING_MP_LINK: blankable(
      z
        .string()
        .url()
        .refine((u) => /^https:\/\/(mpago\.la|link\.mercadopago\.com\.ar|(www\.)?mercadopago\.com\.ar)\//.test(u), {
          message: 'BILLING_MP_LINK tiene que ser un link de Mercado Pago con https:// (mpago.la o mercadopago.com.ar)',
        }),
    ),
    BILLING_WHATSAPP: blankable(
      z.string().regex(/^\d{10,15}$/, 'BILLING_WHATSAPP va con código de país, solo números (ej. 5492923123456)'),
    ),
    /**
     * Fotos del club (logo, banner, complejo), en cualquier almacenamiento que hable S3: SeaweedFS en local, Supabase
     * Storage y, más adelante, AWS S3. Cambiar de proveedor es cambiar estas variables.
     * STORAGE_ENDPOINT: vacío para AWS; con valor (local, Supabase) se usan rutas `<endpoint>/<bucket>/<clave>`.
     * STORAGE_PUBLIC_URL: de dónde lee el navegador las fotos, sin barra al final (el bucket es de lectura pública).
     * Sin las variables, la API arranca igual y las fotos no se pueden subir. Obligatorias en producción.
     */
    STORAGE_ENDPOINT: blankable(z.string().url('STORAGE_ENDPOINT tiene que ser una URL (ver .env.example)')),
    STORAGE_REGION: blankable(z.string().min(1)).transform((s) => s ?? 'us-east-1'),
    STORAGE_BUCKET: blankable(
      z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'STORAGE_BUCKET no es un nombre válido'),
    ),
    STORAGE_ACCESS_KEY_ID: blankable(z.string().min(1)),
    STORAGE_SECRET_ACCESS_KEY: blankable(z.string().min(1)),
    STORAGE_PUBLIC_URL: blankable(
      z
        .string()
        .url('STORAGE_PUBLIC_URL tiene que ser una URL (ver .env.example)')
        .transform((u) => u.replace(/\/+$/, '')),
    ),
  })
  .superRefine((e, ctx) => {
    const storage = [
      'STORAGE_BUCKET',
      'STORAGE_ACCESS_KEY_ID',
      'STORAGE_SECRET_ACCESS_KEY',
      'STORAGE_PUBLIC_URL',
    ] as const;
    const missing = storage.filter((k) => !e[k]);
    // A medias es peor que nada: subiría fotos que después nadie puede ver (o al revés).
    if (missing.length && (missing.length < storage.length || e.NODE_ENV === 'production')) {
      for (const k of missing) {
        ctx.addIssue({
          code: 'custom',
          path: [k],
          message:
            e.NODE_ENV === 'production'
              ? 'en producción hace falta para guardar las fotos de los clubes (ver docs/deploy.md)'
              : 'falta: las variables STORAGE_* van todas juntas o ninguna (ver .env.example)',
        });
      }
    }
    // Supabase siempre necesita su endpoint S3: sin él, el SDK iría a AWS y recién fallaría la primera subida.
    if (e.STORAGE_PUBLIC_URL?.includes('.supabase.co') && !e.STORAGE_ENDPOINT) {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_ENDPOINT'],
        message: 'falta el Endpoint de "S3 Connection" de Supabase (ver docs/deploy.md); vacío es solo para AWS',
      });
    }
    if (e.NODE_ENV !== 'production') return;
    // Los valores del .env.example son del almacenamiento local: copiados a producción, la API no tendría dónde subir.
    const localStorage = [e.STORAGE_ENDPOINT, e.STORAGE_PUBLIC_URL].some(
      (u) => u && /\/\/(localhost|127\.0\.0\.1)[:/]/.test(u),
    );
    if (localStorage || e.STORAGE_SECRET_ACCESS_KEY === 'pelotaya_local') {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_ENDPOINT'],
        message: 'son los valores del almacenamiento local (.env.example): en producción van los de Supabase o AWS',
      });
    }
    for (const k of ['STORAGE_ENDPOINT', 'STORAGE_PUBLIC_URL'] as const) {
      if (e[k] && !e[k].startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: [k], message: 'en producción tiene que empezar con https://' });
      }
    }
    // Las claves de prueba de Cloudflare aprueban cualquier token: en producción apagarían el captcha sin avisar.
    if (TURNSTILE_TEST_SECRET.test(e.TURNSTILE_SECRET_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['TURNSTILE_SECRET_KEY'],
        message: 'es una clave de PRUEBA de Cloudflare: en producción va la clave secreta real del sitio',
      });
    }
    if (!e.COOKIE_DOMAIN) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_DOMAIN'],
        message:
          'en producción hay que indicar el dominio de la cookie (ej. .pelotaya.com.ar); sin él, el panel no ve la sesión',
      });
    }
    if (!e.WEB_PROXY_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_PROXY_SECRET'],
        message:
          'en producción hace falta (el mismo valor que en la web); sin él, todos los jugadores comparten el límite',
      });
    }
    if (!e.TURNSTILE_ALLOWED_HOSTNAMES.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['TURNSTILE_ALLOWED_HOSTNAMES'],
        message: 'en producción hay que indicar los dominios del sitio (ej. pelotaya.com.ar)',
      });
    }
  });

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Valida un conjunto de variables (exportado para testear las reglas de producción). */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  ');
    throw new Error(`Variables de entorno inválidas (revisá .env contra .env.example):\n  ${detail}`);
  }
  return parsed.data;
}

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
