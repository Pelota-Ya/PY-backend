import { joinMessages } from './api-exception.filter';

describe('joinMessages', () => {
  it('saca la ruta de los objetos anidados', () => {
    expect(joinMessages(['owner.Ingresá el nombre del dueño.'])).toBe('Ingresá el nombre del dueño.');
    expect(joinMessages(['schedule.1.El precio puede ser hasta $100.000.000.'])).toBe(
      'El precio puede ser hasta $100.000.000.',
    );
  });
  it('junta varios mensajes sin doble punto', () => {
    expect(joinMessages(['Ingresá la dirección.', 'Ingresá la localidad.'])).toBe(
      'Ingresá la dirección. Ingresá la localidad.',
    );
  });
  it('no toca mensajes sin ruta ni números con punto', () => {
    expect(joinMessages(['El precio puede ser hasta $100.000.000.'])).toBe('El precio puede ser hasta $100.000.000.');
  });
});
