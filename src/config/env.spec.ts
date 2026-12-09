import { parseEnv, TURNSTILE_TEST_SECRET } from './env';

const TEST_KEY = '1x0000000000000000000000000000000AA';
const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  JWT_SECRET: 'x'.repeat(48),
  TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
  CORS_ORIGINS: 'https://panel.canchaya.com.ar',
};

describe('TURNSTILE_TEST_SECRET', () => {
  it('reconoce las tres claves secretas de prueba de Cloudflare', () => {
    for (const k of [TEST_KEY, '2x0000000000000000000000000000000AA', '3x0000000000000000000000000000000AA']) {
      expect(TURNSTILE_TEST_SECRET.test(k)).toBe(true);
    }
  });

  it('no confunde una clave real', () => {
    expect(TURNSTILE_TEST_SECRET.test('0x4AAAAAAABkMYinukE8nzYS_SOMETHINGREAL')).toBe(false);
  });
});

describe('parseEnv: reglas de producción de Turnstile', () => {
  it('en local acepta la clave de prueba y sin dominios', () => {
    expect(parseEnv({ ...base, TURNSTILE_SECRET_KEY: TEST_KEY }).TURNSTILE_ALLOWED_HOSTNAMES).toEqual([]);
  });

  it('en producción NO arranca con la clave de prueba', () => {
    expect(() =>
      parseEnv({
        ...base,
        NODE_ENV: 'production',
        TURNSTILE_SECRET_KEY: TEST_KEY,
        TURNSTILE_ALLOWED_HOSTNAMES: 'canchaya.com.ar',
        COOKIE_DOMAIN: '.canchaya.com.ar',
      }),
    ).toThrow(/TURNSTILE_SECRET_KEY/);
  });

  it('en producción exige los dominios permitidos', () => {
    expect(() => parseEnv({ ...base, NODE_ENV: 'production', TURNSTILE_SECRET_KEY: '0x-real-secret' })).toThrow(
      /TURNSTILE_ALLOWED_HOSTNAMES/,
    );
  });

  it('en producción con clave real y dominios: OK (normaliza la lista)', () => {
    const e = parseEnv({
      ...base,
      NODE_ENV: 'production',
      TURNSTILE_SECRET_KEY: '0x-real-secret',
      TURNSTILE_ALLOWED_HOSTNAMES: 'CanchaYa.com.ar, www.canchaya.com.ar',
      COOKIE_DOMAIN: '.canchaya.com.ar',
    });
    expect(e.TURNSTILE_ALLOWED_HOSTNAMES).toEqual(['canchaya.com.ar', 'www.canchaya.com.ar']);
  });
});

describe('parseEnv: COOKIE_DOMAIN', () => {
  const prod = {
    ...base,
    NODE_ENV: 'production',
    TURNSTILE_SECRET_KEY: '0x-real-secret',
    TURNSTILE_ALLOWED_HOSTNAMES: 'canchaya.com.ar',
  };

  it('en local es opcional', () => {
    expect(parseEnv({ ...base, TURNSTILE_SECRET_KEY: TEST_KEY }).COOKIE_DOMAIN).toBeUndefined();
  });

  it('en producción es obligatorio (sin él, el panel no ve la sesión)', () => {
    expect(() => parseEnv(prod)).toThrow(/COOKIE_DOMAIN/);
  });

  it('rechaza algo que no es un dominio', () => {
    expect(() => parseEnv({ ...prod, COOKIE_DOMAIN: 'https://canchaya.com.ar' })).toThrow(/COOKIE_DOMAIN/);
  });

  it('acepta el dominio con punto adelante', () => {
    expect(parseEnv({ ...prod, COOKIE_DOMAIN: '.canchaya.com.ar' }).COOKIE_DOMAIN).toBe('.canchaya.com.ar');
  });
});
