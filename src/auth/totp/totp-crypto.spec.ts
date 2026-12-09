import { decryptSecret, encryptSecret, hashBackupCode, newBackupCodes } from './totp-crypto';

jest.mock('@/config/env', () => ({ env: () => ({ TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64url') }) }));

describe('totp-crypto', () => {
  it('cifra y descifra; cada cifrado es distinto y no contiene el secreto', () => {
    const secret = Buffer.from('12345678901234567890');
    const a = encryptSecret(secret, 'ana');
    const b = encryptSecret(secret, 'ana');
    expect(a).not.toBe(b);
    expect(a).toMatch(/^v1\./);
    expect(a).not.toContain(secret.toString('base64url'));
    expect(decryptSecret(a, 'ana')).toEqual(secret);
    // Copiado a otra persona no se descifra.
    expect(() => decryptSecret(a, 'beto')).toThrow();
  });

  it('un secreto alterado no se descifra', () => {
    const [v, iv, tag, data] = encryptSecret(Buffer.from('secreto'), 'ana').split('.');
    const flipped = data.startsWith('A') ? `B${data.slice(1)}` : `A${data.slice(1)}`;
    expect(() => decryptSecret([v, iv, tag, flipped].join('.'), 'ana')).toThrow();
  });

  it('10 códigos de respaldo distintos; el hash ignora guiones, espacios y mayúsculas', () => {
    const codes = newBackupCodes();
    expect(new Set(codes).size).toBe(10);
    const [c] = codes;
    expect(hashBackupCode(c)).toBe(hashBackupCode(` ${c.replace('-', '').toUpperCase()} `));
    expect(hashBackupCode(c)).not.toBe(hashBackupCode(codes[1]));
  });
});
