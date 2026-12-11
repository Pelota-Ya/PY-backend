import { phoneFilter } from './customer-directory.service';

describe('phoneFilter (buscar un jugador por celular)', () => {
  it('un número completo se normaliza y se busca igual, como lo escriba el encargado', () => {
    expect(phoneFilter('011 15-2345-6789')).toEqual({ exact: true, value: '+5491123456789' });
    expect(phoneFilter('+54 9 11 2345-6789')).toEqual({ exact: true, value: '+5491123456789' });
  });

  it('una parte busca esos dígitos en cualquier lugar, sin el 0 de larga distancia', () => {
    expect(phoneFilter('2345')).toEqual({ exact: false, value: '%2345%' });
    expect(phoneFilter('0221')).toEqual({ exact: false, value: '%221%' });
  });

  it('sin característica, con el 15 adelante, busca el número sin el 15', () => {
    expect(phoneFilter('15 3456-7890')).toEqual({ exact: false, value: '%34567890%' });
    expect(phoneFilter('15-345678')).toEqual({ exact: false, value: '%345678%' });
    // Corto: puede ser parte de cualquier número, el 15 se busca tal cual.
    expect(phoneFilter('1534')).toEqual({ exact: false, value: '%1534%' });
  });

  it('menos de 3 dígitos no filtra por celular', () => {
    expect(phoneFilter('12')).toBeNull();
  });
});
