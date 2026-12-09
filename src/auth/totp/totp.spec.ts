import { base32Encode, codeAt, otpauthUrl, stepAt, verify } from './totp';

// Vectores de prueba del RFC 6238 (apéndice B), SHA-1, secreto ASCII "12345678901234567890". El RFC da 8 dígitos;
// los 6 de la derecha son los nuestros.
const secret = Buffer.from('12345678901234567890');
const at = (s: number) => new Date(s * 1000);

describe('totp', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('a los %i s da %s (RFC 6238)', (s, code) => {
    expect(codeAt(secret, stepAt(at(s)))).toBe(code);
  });

  it('base32 como lo leen las apps', () => {
    expect(base32Encode(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Encode(Buffer.from('f'))).toBe('MY');
  });

  it('acepta el paso anterior y el siguiente, no más', () => {
    const now = at(1111111111);
    const step = stepAt(now);
    expect(verify(secret, codeAt(secret, step - 1), now, null)).toBe(step - 1);
    expect(verify(secret, codeAt(secret, step + 1), now, null)).toBe(step + 1);
    expect(verify(secret, codeAt(secret, step - 2), now, null)).toBeNull();
    expect(verify(secret, codeAt(secret, step + 2), now, null)).toBeNull();
  });

  it('un código ya usado no vale de nuevo', () => {
    const now = at(1111111111);
    const step = stepAt(now);
    expect(verify(secret, codeAt(secret, step), now, step)).toBeNull();
    expect(verify(secret, codeAt(secret, step + 1), now, step)).toBe(step + 1);
  });

  it('rechaza lo que no son 6 dígitos', () => {
    expect(verify(secret, '05047', at(1111111111), null)).toBeNull();
    expect(verify(secret, '050471 ', at(1111111111), null)).toBeNull();
  });

  it('otpauth URL con emisor y secreto', () => {
    expect(otpauthUrl(secret, 'ana@pelotaya.com.ar')).toBe(
      'otpauth://totp/Pelota%20Ya%20Admin%3Aana%40pelotaya.com.ar?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Pelota+Ya+Admin&algorithm=SHA1&digits=6&period=30',
    );
  });
});
