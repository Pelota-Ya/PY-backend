import { parsePhoneNumberFromString } from 'libphonenumber-js';

/**
 * Normaliza un teléfono argentino a E.164 móvil (+549…). Acepta "11 2345-6789", "011 15-2345-6789",
 * "+54 9 11 2345-6789". Devuelve null si no es un número válido.
 */
export function normalizeArPhone(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, '');
  let parsed = parsePhoneNumberFromString(digits, 'AR');
  if (!parsed?.isValid()) {
    // "011 15-2345-6789" → sin el 0 de larga distancia ni el 15 de celular. Solo si tal cual no es válido: en
    // "221 512-3456" (La Plata) el 5-1 es parte del número.
    const local = digits.replace(/^0/, '').match(/^(\d{2,4})15(\d{6,8})$/);
    parsed = local ? parsePhoneNumberFromString(local[1] + local[2], 'AR') : undefined;
  }
  if (!parsed?.isValid()) return null;
  let e164 = parsed.number as string;
  // Celulares argentinos en E.164 llevan el 9 después del 54.
  if (e164.startsWith('+54') && !e164.startsWith('+549')) e164 = '+549' + e164.slice(3);
  return e164;
}
