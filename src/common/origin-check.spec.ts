import type { NextFunction, Request, Response } from 'express';
import { originCheck } from './origin-check';

const run = (method: string, origin?: string) => {
  const next = jest.fn() as unknown as NextFunction;
  const json = jest.fn();
  const res = { status: jest.fn(() => ({ json })) } as unknown as Response;
  originCheck(['http://localhost:3002'])({ method, headers: origin ? { origin } : {} } as Request, res, next);
  return { next: next as unknown as jest.Mock, status: res.status as jest.Mock };
};

describe('originCheck', () => {
  it('deja pasar un POST del dashboard', () => expect(run('POST', 'http://localhost:3002').next).toHaveBeenCalled());
  it('bloquea un POST desde otro origen (CSRF)', () =>
    expect(run('POST', 'https://evil.com').status).toHaveBeenCalledWith(403));
  it('deja pasar GETs de cualquier origen', () => expect(run('GET', 'https://evil.com').next).toHaveBeenCalled());
  it('deja pasar requests sin Origin (no son de un navegador)', () => expect(run('POST').next).toHaveBeenCalled());
});
