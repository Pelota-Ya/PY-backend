import type { NextFunction, Request, Response } from 'express';
import { webProxyIp } from './web-proxy';

const SECRET = 's'.repeat(32);
const run = (headers: Record<string, string>, secret: string | undefined = SECRET) => {
  const next = jest.fn();
  const status = jest.fn(() => ({ json: jest.fn() }));
  const req = { headers, ip: '10.0.0.1' } as unknown as Request;
  webProxyIp(secret)(req, { status } as unknown as Response, next as NextFunction);
  return { ip: req.ip, next, status };
};

describe('webProxyIp', () => {
  it('con el secreto correcto usa la IP que manda la web', () => {
    const r = run({ 'x-web-proxy-secret': SECRET, 'x-web-client-ip': '181.20.30.40' });
    expect(r.ip).toBe('181.20.30.40');
    expect(r.next).toHaveBeenCalled();
  });

  it('sin el secreto no le cree a la IP: nadie esquiva el límite inventando una', () => {
    const r = run({ 'x-web-client-ip': '181.20.30.40' });
    expect(r.ip).toBe('10.0.0.1');
    expect(r.next).toHaveBeenCalled();
  });

  it('corta si el secreto no coincide', () => {
    const r = run({ 'x-web-proxy-secret': 'otro', 'x-web-client-ip': '181.20.30.40' });
    expect(r.status).toHaveBeenCalledWith(403);
    expect(r.next).not.toHaveBeenCalled();
  });

  it('ignora una IP que no es una IP', () => {
    expect(run({ 'x-web-proxy-secret': SECRET, 'x-web-client-ip': 'hola' }).ip).toBe('10.0.0.1');
  });

  it('sin secreto cargado (local) sigue igual', () => {
    const r = run({ 'x-web-proxy-secret': 'algo', 'x-web-client-ip': '181.20.30.40' }, '');
    expect(r.ip).toBe('10.0.0.1');
    expect(r.next).toHaveBeenCalled();
  });
});
