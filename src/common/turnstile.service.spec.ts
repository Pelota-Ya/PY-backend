import { TURNSTILE_VERIFY_URL, TurnstileService } from './turnstile.service';

const mockEnv = { TURNSTILE_SECRET_KEY: 'test-secret', TURNSTILE_ALLOWED_HOSTNAMES: [] as string[] };
jest.mock('@/config/env', () => ({ env: () => mockEnv }));

const reply = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

describe('TurnstileService', () => {
  const service = new TurnstileService();
  const fetchMock = jest.spyOn(global, 'fetch');

  beforeAll(() => jest.spyOn(service['logger'], 'warn').mockImplementation());
  beforeAll(() => jest.spyOn(service['logger'], 'error').mockImplementation());
  afterEach(() => fetchMock.mockReset());

  it('token válido: pasa y le manda a Cloudflare el secreto, el token y la IP', async () => {
    fetchMock.mockImplementation(() => reply(200, { success: true }));
    await expect(service.verify('tok', '1.2.3.4')).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    const sent = init?.body as URLSearchParams;
    expect(sent.get('secret')).toBe('test-secret');
    expect(sent.get('response')).toBe('tok');
    expect(sent.get('remoteip')).toBe('1.2.3.4');
  });

  it('sin token: CAPTCHA_FAILED sin llamar a Cloudflare', async () => {
    await expect(service.verify(undefined)).rejects.toMatchObject({ response: { code: 'CAPTCHA_FAILED' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('token inválido o vencido: CAPTCHA_FAILED', async () => {
    fetchMock.mockImplementation(() => reply(200, { success: false, 'error-codes': ['timeout-or-duplicate'] }));
    await expect(service.verify('tok')).rejects.toMatchObject({
      response: { code: 'CAPTCHA_FAILED', statusCode: 400 },
    });
  });

  it('clave secreta mal configurada: rechaza y lo loguea como error', async () => {
    fetchMock.mockImplementation(() => reply(200, { success: false, 'error-codes': ['invalid-input-secret'] }));
    await expect(service.verify('tok')).rejects.toMatchObject({ response: { code: 'CAPTCHA_FAILED' } });
    expect(service['logger'].error).toHaveBeenCalled();
  });

  it('Cloudflare no responde (timeout o red): acepta igual (fail-open)', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new DOMException('timeout', 'TimeoutError')));
    await expect(service.verify('tok')).resolves.toBeUndefined();
  });

  it('con dominios configurados: rechaza un captcha resuelto en otro sitio', async () => {
    mockEnv.TURNSTILE_ALLOWED_HOSTNAMES = ['pelotaya.com.ar'];
    fetchMock.mockImplementation(() => reply(200, { success: true, hostname: 'otro-sitio.com' }));
    await expect(service.verify('tok')).rejects.toMatchObject({ response: { code: 'CAPTCHA_FAILED' } });
    fetchMock.mockImplementation(() => reply(200, { success: true, hostname: 'pelotaya.com.ar' }));
    await expect(service.verify('tok')).resolves.toBeUndefined();
    mockEnv.TURNSTILE_ALLOWED_HOSTNAMES = [];
  });

  it('Cloudflare con error 5xx: acepta igual (fail-open)', async () => {
    fetchMock.mockImplementation(() => reply(503, {}));
    await expect(service.verify('tok')).resolves.toBeUndefined();
  });
});
