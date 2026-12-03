import type { CookieOptions } from 'express';
import { env } from '@/config/env';

export const sessionCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: env().NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
});
