import { normalizeArPhone } from './phone';

describe('normalizeArPhone', () => {
  it.each([
    ['formato habitual', '11 2345-6789'],
    ['con 0 y 15', '011 15-2345-6789'],
    ['internacional con 9', '+54 9 11 2345-6789'],
    ['todo junto', '1123456789'],
  ])('%s → mismo cliente', (_, raw) => {
    expect(normalizeArPhone(raw)).toBe('+5491123456789');
  });

  it('un número de otra provincia también normaliza', () => {
    expect(normalizeArPhone('0351 15 456-7890')).toBe('+5493514567890');
  });

  it.each([
    ['221 512-3456', '+5492215123456'],
    ['221 555-1234', '+5492215551234'],
    ['0221 15 512-3456', '+5492215123456'],
  ])('La Plata: el 5-1 de "%s" no es un prefijo 15', (raw, expected) => {
    expect(normalizeArPhone(raw)).toBe(expected);
  });

  it.each(['123', 'hola', ''])('rechaza "%s"', (raw) => {
    expect(normalizeArPhone(raw)).toBeNull();
  });
});
