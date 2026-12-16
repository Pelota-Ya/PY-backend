import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateManualBookingDto } from '../panel/panel.dto';
import { CreatePublicBookingDto } from '../public/public.dto';
import { CreateRecurringBookingDto, UpdateRecurringBookingDto } from '../recurring-bookings/recurring-bookings.dto';
import { PERSON_NAME, PERSON_NAME_MAX, PERSON_NAME_TOO_LONG } from './person-name';

describe('PERSON_NAME', () => {
  it.each(['Martín Gómez', 'María José', "O'Brien", 'J. Pérez', 'Ana-Laura', 'Ñandú', 'Zoë'])('acepta %s', (n) =>
    expect(PERSON_NAME.test(n)).toBe(true),
  );
  it.each(['Juan 2', 'Pepe!', '123', '-Ana', 'Ana_b', 'ana@mail'])('rechaza %s', (n) =>
    expect(PERSON_NAME.test(n)).toBe(false),
  );
});

describe('DTOs con nombre de persona y precio', () => {
  const errors = <T extends object>(cls: new () => T, body: object) =>
    validateSync(plainToInstance(cls, body)).map((e) => e.property);

  const publicBooking = {
    courtId: '6f1c1a7e-1d2b-4c3d-8e9f-0a1b2c3d4e5f',
    startsAt: '2026-12-02T21:00:00-03:00',
    phone: '11 2345-6789',
  };
  it('reserva web: rechaza un nombre con números', () => {
    expect(errors(CreatePublicBookingDto, { ...publicBooking, name: 'Juan 23' })).toContain('name');
    expect(errors(CreatePublicBookingDto, { ...publicBooking, name: 'Juan Pérez' })).not.toContain('name');
  });

  const manual = {
    courtId: '6f1c1a7e-1d2b-4c3d-8e9f-0a1b2c3d4e5f',
    kind: 'booking',
    startsAt: '2026-12-02T21:00:00-03:00',
    endsAt: '2026-12-02T22:00:00-03:00',
    customerName: 'Juan Pérez',
    customerPhone: '11 2345-6789',
  };
  it('turno manual: tope de precio y nombre', () => {
    expect(errors(CreateManualBookingDto, { ...manual, price: 100_000_001 })).toContain('price');
    expect(errors(CreateManualBookingDto, { ...manual, price: 38_000 })).not.toContain('price');
    expect(errors(CreateManualBookingDto, { ...manual, customerName: 'Cliente #1' })).toContain('customerName');
  });

  // Mensajes del nombre del cliente: uno demasiado largo no dice "Ingresá el nombre", que confunde.
  const nameMessages = (cls: new () => object, body: object) =>
    validateSync(plainToInstance(cls, body))
      .filter((e) => e.property === 'customerName')
      .flatMap((e) => Object.values(e.constraints ?? {}));
  const long = 'a'.repeat(PERSON_NAME_MAX + 1);
  const recurring = { customerName: 'Juan Pérez', customerPhone: '11 2345-6789' };

  it.each([
    ['turno manual', CreateManualBookingDto, manual],
    ['alta de turno fijo', CreateRecurringBookingDto, recurring],
    ['edición de turno fijo', UpdateRecurringBookingDto, recurring],
  ] as const)('%s: un nombre largo dice el tope, uno corto pide el nombre', (_, cls, body) => {
    expect(nameMessages(cls, { ...body, customerName: long })).toEqual([PERSON_NAME_TOO_LONG]);
    expect(nameMessages(cls, { ...body, customerName: 'a'.repeat(PERSON_NAME_MAX) })).toEqual([]);
    expect(nameMessages(cls, { ...body, customerName: 'J' })).toEqual(['Ingresá el nombre del cliente.']);
  });
});
