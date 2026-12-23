import { parseEnv, TURNSTILE_TEST_SECRET } from './env';

const TEST_KEY = '1x0000000000000000000000000000000AA';
const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  JWT_SECRET: 'x'.repeat(48),
  TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
  CORS_ORIGINS: 'https://panel.pelotaya.com.ar',
};
/** Lo que producción exige para las fotos (lo prueba el bloque de STORAGE_*). */
const prodStorage = {
  STORAGE_BUCKET: 'club-images',
  STORAGE_ACCESS_KEY_ID: 'id',
  STORAGE_SECRET_ACCESS_KEY: 'secret',
  STORAGE_PUBLIC_URL: 'https://fotos.pelotaya.com.ar',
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
        TURNSTILE_ALLOWED_HOSTNAMES: 'pelotaya.com.ar',
        COOKIE_DOMAIN: '.pelotaya.com.ar',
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
      ...prodStorage,
      NODE_ENV: 'production',
      TURNSTILE_SECRET_KEY: '0x-real-secret',
      TURNSTILE_ALLOWED_HOSTNAMES: 'PelotaYa.com.ar, www.pelotaya.com.ar',
      WEB_PROXY_SECRET: 's'.repeat(32),
      COOKIE_DOMAIN: '.pelotaya.com.ar',
    });
    expect(e.TURNSTILE_ALLOWED_HOSTNAMES).toEqual(['pelotaya.com.ar', 'www.pelotaya.com.ar']);
  });
});

describe('parseEnv: COOKIE_DOMAIN', () => {
  const prod = {
    ...base,
    ...prodStorage,
    NODE_ENV: 'production',
    TURNSTILE_SECRET_KEY: '0x-real-secret',
    TURNSTILE_ALLOWED_HOSTNAMES: 'pelotaya.com.ar',
    WEB_PROXY_SECRET: 's'.repeat(32),
  };

  it('en local es opcional', () => {
    expect(parseEnv({ ...base, TURNSTILE_SECRET_KEY: TEST_KEY }).COOKIE_DOMAIN).toBeUndefined();
  });

  it('en producción es obligatorio (sin él, el panel no ve la sesión)', () => {
    expect(() => parseEnv(prod)).toThrow(/COOKIE_DOMAIN/);
  });

  it('rechaza algo que no es un dominio', () => {
    expect(() => parseEnv({ ...prod, COOKIE_DOMAIN: 'https://pelotaya.com.ar' })).toThrow(/COOKIE_DOMAIN/);
  });

  it('acepta el dominio con punto adelante', () => {
    expect(parseEnv({ ...prod, COOKIE_DOMAIN: '.pelotaya.com.ar' }).COOKIE_DOMAIN).toBe('.pelotaya.com.ar');
  });
});

describe('parseEnv: WEB_PROXY_SECRET', () => {
  const local = { ...base, TURNSTILE_SECRET_KEY: TEST_KEY };

  it('en local es opcional, pero si está tiene que ser largo', () => {
    expect(parseEnv({ ...local, WEB_PROXY_SECRET: '' }).WEB_PROXY_SECRET).toBeUndefined();
    expect(() => parseEnv({ ...local, WEB_PROXY_SECRET: 'corto' })).toThrow(/WEB_PROXY_SECRET/);
  });

  it('en producción es obligatorio', () => {
    expect(() => parseEnv({ ...local, NODE_ENV: 'production' })).toThrow(/WEB_PROXY_SECRET/);
  });
});

describe('parseEnv: BILLING_*', () => {
  const local = { ...base, TURNSTILE_SECRET_KEY: TEST_KEY };

  it('vacías en el .env cuentan como no cargadas', () => {
    const e = parseEnv({ ...local, BILLING_PRICE: '', BILLING_ALIAS: '', BILLING_CBU: '', BILLING_MP_LINK: '' });
    expect([e.BILLING_PRICE, e.BILLING_ALIAS, e.BILLING_CBU, e.BILLING_MP_LINK]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('valida el formato de lo que se carga', () => {
    expect(parseEnv({ ...local, BILLING_PRICE: '25000' }).BILLING_PRICE).toBe(25000);
    expect(() => parseEnv({ ...local, BILLING_PRICE: '25.000' })).toThrow(/BILLING_PRICE/);
    expect(() => parseEnv({ ...local, BILLING_CBU: '123' })).toThrow(/BILLING_CBU/);
    expect(() => parseEnv({ ...local, BILLING_MP_LINK: 'http://mpago.la/x' })).toThrow(/BILLING_MP_LINK/);
    expect(() => parseEnv({ ...local, BILLING_MP_LINK: 'https://mpago.la.evil.com/x' })).toThrow(/BILLING_MP_LINK/);
    expect(parseEnv({ ...local, BILLING_MP_LINK: 'https://mpago.la/2abc' }).BILLING_MP_LINK).toBe(
      'https://mpago.la/2abc',
    );
    expect(() => parseEnv({ ...local, BILLING_WHATSAPP: '+54 9 2923' })).toThrow(/BILLING_WHATSAPP/);
  });
});

describe('parseEnv: STORAGE_* (fotos del club)', () => {
  const local = { ...base, TURNSTILE_SECRET_KEY: TEST_KEY };
  const storage = {
    STORAGE_ENDPOINT: 'http://localhost:9010',
    STORAGE_BUCKET: 'club-images',
    STORAGE_ACCESS_KEY_ID: 'pelotaya',
    STORAGE_SECRET_ACCESS_KEY: 'pelotaya_local',
    STORAGE_PUBLIC_URL: 'http://localhost:9010/club-images/',
  };

  it('en local se puede arrancar sin almacenamiento', () => {
    expect(parseEnv(local).STORAGE_BUCKET).toBeUndefined();
  });

  it('a medias no arranca: diría que subió una foto que nadie puede ver', () => {
    expect(() => parseEnv({ ...local, ...storage, STORAGE_PUBLIC_URL: '' })).toThrow(/STORAGE_PUBLIC_URL/);
  });

  it('saca la barra final de la URL pública y usa us-east-1 si no hay región', () => {
    const e = parseEnv({ ...local, ...storage });
    expect([e.STORAGE_PUBLIC_URL, e.STORAGE_REGION]).toEqual(['http://localhost:9010/club-images', 'us-east-1']);
  });

  const prod = {
    ...base,
    NODE_ENV: 'production',
    TURNSTILE_SECRET_KEY: '0x4AAAAAAAREAL',
    TURNSTILE_ALLOWED_HOSTNAMES: 'pelotaya.com.ar',
    COOKIE_DOMAIN: '.pelotaya.com.ar',
    WEB_PROXY_SECRET: 'x'.repeat(48),
  };
  const supabase = {
    STORAGE_ENDPOINT: 'https://abc.storage.supabase.co/storage/v1/s3',
    STORAGE_BUCKET: 'club-images',
    STORAGE_ACCESS_KEY_ID: 'id-real',
    STORAGE_SECRET_ACCESS_KEY: 'secreto-real',
    STORAGE_PUBLIC_URL: 'https://abc.supabase.co/storage/v1/object/public/club-images',
  };

  it('en producción es obligatorio', () => {
    expect(() => parseEnv(prod)).toThrow(/STORAGE_BUCKET/);
  });

  it('en producción arranca con Supabase', () => {
    expect(parseEnv({ ...prod, ...supabase }).STORAGE_BUCKET).toBe('club-images');
  });

  it('en producción no arranca con los valores locales del .env.example', () => {
    expect(() => parseEnv({ ...prod, ...storage, STORAGE_PUBLIC_URL: supabase.STORAGE_PUBLIC_URL })).toThrow(
      /almacenamiento local/,
    );
    expect(() => parseEnv({ ...prod, ...supabase, STORAGE_SECRET_ACCESS_KEY: 'pelotaya_local' })).toThrow(
      /almacenamiento local/,
    );
  });

  it('en producción las URLs van con https', () => {
    expect(() => parseEnv({ ...prod, ...supabase, STORAGE_PUBLIC_URL: 'http://fotos.pelotaya.com.ar' })).toThrow(
      /STORAGE_PUBLIC_URL: en producción tiene que empezar con https/,
    );
  });

  it('con Supabase, sin el endpoint S3 no arranca (iría a AWS)', () => {
    expect(() => parseEnv({ ...local, ...supabase, STORAGE_ENDPOINT: '' })).toThrow(/STORAGE_ENDPOINT/);
  });
});
