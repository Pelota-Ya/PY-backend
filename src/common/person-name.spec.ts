import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateManualBookingDto } from '../panel/panel.dto';
import { CreatePublicBookingDto } from '../public/public.dto';
import { PERSON_NAME } from './person-name';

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
});
