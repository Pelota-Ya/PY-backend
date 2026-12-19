import { generateKeyPairSync } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { GoogleTokenService } from '../google-token.service';

const CLIENT_ID = 'prueba.apps.googleusercontent.com';
jest.mock('@/config/env', () => ({ env: () => ({ GOOGLE_CLIENT_ID: CLIENT_ID }) }));

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (k: ReturnType<typeof pair>) => k.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const google = pair();
const other = pair();
const claims = { sub: '1', email: 'Ana@Gmail.com', email_verified: true, name: 'Ana' };

describe('GoogleTokenService', () => {
  const jwt = new JwtService({ secret: 'el-secreto-de-la-api' });
  let service: GoogleTokenService;
  let fetchMock: jest.SpyInstance;

  const token = (over: object = {}, o: { key?: string; kid?: string; aud?: string; iss?: string; exp?: number } = {}) =>
    new JwtService({}).sign(
      { ...claims, ...over },
      {
        privateKey: o.key ?? pem(google),
        algorithm: 'RS256',
        keyid: o.kid ?? 'k1',
        audience: o.aud ?? CLIENT_ID,
        issuer: o.iss ?? 'https://accounts.google.com',
        expiresIn: o.exp ?? 3600,
      },
    );
  const rejects = (t: string, status = 401) => expect(service.verify(t)).rejects.toMatchObject({ status });

  beforeEach(() => {
    service = new GoogleTokenService(jwt);
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(Response.json({ keys: [{ ...google.publicKey.export({ format: 'jwk' }), kid: 'k1' }] })),
      );
  });
  afterEach(() => jest.restoreAllMocks());

  it('acepta una credencial de Google para nuestra app y lee las claves una sola vez', async () => {
    await expect(service.verify(token())).resolves.toEqual({ sub: '1', email: 'ana@gmail.com', name: 'Ana' });
    await service.verify(token());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rechaza firma ajena, otra app, otro emisor, vencida y email sin verificar', async () => {
    await rejects(token({}, { key: pem(other) }));
    await rejects(token({}, { aud: 'otra.apps.googleusercontent.com' }));
    await rejects(token({}, { iss: 'https://evil.com' }));
    await rejects(token({}, { exp: -10 }));
    await rejects(token({ email_verified: false }));
    await rejects('a.b.c');
    const b64 = (text: string) => Buffer.from(text).toString('base64url');
    await rejects(`${b64('{"alg":"RS256","typ":"JWT","kid":"k1"}')}.${b64('no es json')}.x`);
    // Firmada con el secreto de la API (HS256): no vale como si fuera de Google.
    await rejects(jwt.sign(claims, { keyid: 'k1', audience: CLIENT_ID, issuer: 'https://accounts.google.com' }));
  });

  it('con claves desconocidas no le pega a Google en cada intento', async () => {
    await rejects(token({}, { kid: 'x1' }));
    await rejects(token({}, { kid: 'x2' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('si Google no responde, 503', async () => {
    fetchMock.mockRejectedValue(new Error('sin red'));
    await rejects(token(), 503);
  });
});
