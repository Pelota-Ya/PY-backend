import { wantedOf } from './wanted';

describe('wantedOf', () => {
  it('día lleno: solo el día, aunque manden una hora', () => {
    expect(wantedOf({ name: 'no_slots', wantedDay: 4, wantedHour: 21 })).toEqual({ wantedDay: 4, wantedHour: null });
  });

  it('eligió horario o se le ocupó: día y hora', () => {
    expect(wantedOf({ name: 'slot_selected', wantedDay: 4, wantedHour: 21 })).toEqual({ wantedDay: 4, wantedHour: 21 });
    expect(wantedOf({ name: 'confirm_error', detail: 'slot_taken', wantedDay: 0, wantedHour: 0 })).toEqual({
      wantedDay: 0,
      wantedHour: 0,
    });
  });

  it('otro error al confirmar u otro evento: nada', () => {
    const none = { wantedDay: null, wantedHour: null };
    expect(wantedOf({ name: 'confirm_error', detail: 'bad_phone', wantedDay: 4, wantedHour: 21 })).toEqual(none);
    expect(wantedOf({ name: 'booked', wantedDay: 4, wantedHour: 21 })).toEqual(none);
  });

  it('día sin hora (o al revés) en un turno: nada', () => {
    const none = { wantedDay: null, wantedHour: null };
    expect(wantedOf({ name: 'slot_selected', wantedDay: 4 })).toEqual(none);
    expect(wantedOf({ name: 'slot_selected', wantedHour: 21 })).toEqual(none);
    expect(wantedOf({ name: 'slot_selected', wantedDay: 4, wantedHour: null })).toEqual(none);
  });

  it('sin datos (una web vieja): nada', () => {
    expect(wantedOf({ name: 'no_slots' })).toEqual({ wantedDay: null, wantedHour: null });
  });
});
