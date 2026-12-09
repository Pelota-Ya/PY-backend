import { hashLinkToken, isLinkTokenShaped, LINK_HOURS, newLinkToken } from './password-link';

const NOW = new Date('2026-12-09T15:00:00Z');

describe('newLinkToken', () => {
  it('vence a las 72 horas', () => {
    expect(LINK_HOURS).toBe(72);
    expect(newLinkToken(NOW).expiresAt).toEqual(new Date('2026-12-12T15:00:00Z'));
  });

  it('lo que se guarda es el hash, que no es el token y no se puede volver atrás', () => {
    const { token, hash } = newLinkToken(NOW);
    expect(hash).not.toContain(token);
    expect(hash).toBe(hashLinkToken(token));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('cada link es distinto y entra en una URL sin escapar', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => newLinkToken(NOW).token));
    expect(tokens.size).toBe(50);
    for (const t of tokens) expect(isLinkTokenShaped(t)).toBe(true);
  });
});

describe('isLinkTokenShaped', () => {
  it.each([
    ['vacío', ''],
    ['corto', 'abc'],
    ['con caracteres que no van', `${'a'.repeat(42)}/`],
    ['largo', 'a'.repeat(44)],
  ])('rechaza un token %s sin ir a la base', (_, t) => {
    expect(isLinkTokenShaped(t)).toBe(false);
  });
});
