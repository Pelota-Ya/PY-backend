import { localToInstant } from '@/availability/core/local-time';
import type { RecurringRule } from '../occurrences';
import { bookingClashes, type Clash, clashMessage, rulesOverlap } from './clashes';

const TZ = 'America/Argentina/Buenos_Aires';
const at = (date: string, hhmm: string) =>
  localToInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);
// Martes 21:00, 60 min, desde el 1/12/2026 (martes).
const rule: RecurringRule = {
  dayOfWeek: 2,
  startMinute: 21 * 60,
  durationMinutes: 60,
  weeksOfMonth: [1, 2, 3, 4, 5],
  startsOn: '2026-12-01',
  endsOn: null,
};
const now = new Date('2026-11-30T10:00:00-03:00');
const item = (date: string, from: string, to: string, toDate = date) => ({
  startsAt: at(date, from),
  endsAt: at(toDate, to),
});

describe('bookingClashes', () => {
  it('encuentra una reserva que se pisa con un martes futuro', () => {
    const clashes = bookingClashes(rule, [item('2026-12-15', '20:30', '21:30')], TZ, now);
    expect(clashes.map((c) => c.occurrence.date)).toEqual(['2026-12-15']);
  });

  it('una reserva que termina justo cuando empieza el turno fijo no choca', () => {
    expect(bookingClashes(rule, [item('2026-12-15', '20:00', '21:00')], TZ, now)).toEqual([]);
  });

  it('ignora otros días, fechas antes de startsOn y después de endsOn', () => {
    const limited = { ...rule, endsOn: '2026-12-10' };
    const items = [
      item('2026-12-16', '21:00', '22:00'),
      item('2026-11-24', '21:00', '22:00'),
      item('2026-12-15', '21:00', '22:00'),
    ];
    expect(bookingClashes(limited, items, TZ, now)).toEqual([]);
  });

  it('ignora fechas del turno fijo que ya pasaron', () => {
    const late = new Date('2026-12-01T22:00:00-03:00');
    expect(bookingClashes(rule, [item('2026-12-01', '21:00', '22:00')], TZ, late)).toEqual([]);
  });

  it('un turno fijo que cruza medianoche choca con una reserva de la madrugada siguiente', () => {
    const night = { ...rule, startMinute: 23 * 60 + 30, durationMinutes: 90 }; // martes 23:30 → miércoles 01:00
    const clashes = bookingClashes(night, [item('2026-12-09', '00:00', '01:00')], TZ, now);
    expect(clashes.map((c) => c.occurrence.date)).toEqual(['2026-12-08']);
  });

  it('un bloqueo de varios días choca con el martes que contiene', () => {
    const clashes = bookingClashes(rule, [item('2026-12-14', '08:00', '08:00', '2026-12-17')], TZ, now);
    expect(clashes.map((c) => c.occurrence.date)).toEqual(['2026-12-15']);
  });
});

describe('rulesOverlap', () => {
  it('mismo día y horarios cruzados → se pisan', () => {
    expect(rulesOverlap(rule, { ...rule, startMinute: 21 * 60 + 30 }, TZ)).toBe(true);
  });

  it('uno termina cuando empieza el otro → no se pisan', () => {
    expect(rulesOverlap(rule, { ...rule, startMinute: 22 * 60 }, TZ)).toBe(false);
  });

  it('otro día → no se pisan', () => {
    expect(rulesOverlap(rule, { ...rule, dayOfWeek: 3 }, TZ)).toBe(false);
  });

  it('mismo horario pero en semanas distintas del mes (1º y 2º contra 3º y 4º) → no se pisan', () => {
    expect(rulesOverlap({ ...rule, weeksOfMonth: [1, 2] }, { ...rule, weeksOfMonth: [3, 4] }, TZ)).toBe(false);
  });

  it('el 5º martes contra todos los martes → se pisan, aunque recién en un mes que tenga 5º martes', () => {
    // Diciembre 2026 tiene 5 martes (el 29), así que acá se cruzan pronto; desde enero, recién en marzo 2027.
    const fifth = { ...rule, weeksOfMonth: [5], startsOn: '2027-01-01' };
    expect(rulesOverlap(fifth, { ...rule, startsOn: '2027-01-01' }, TZ)).toBe(true);
  });

  it('al editar, lo que ya pasó no choca: un 5º martes de hace meses no frena a uno que termina antes del próximo', () => {
    // Lunes. Desde hoy (13/12/2026) hasta el fin (20/1/2027) no hay ningún 5º lunes: el 28/12 es el 4º y enero 2027
    // no tiene. El último 5º lunes fue el 30/11/2026, que ya pasó.
    const editing = { ...rule, dayOfWeek: 1, weeksOfMonth: [1, 2, 5], startsOn: '2026-03-01', endsOn: '2027-01-20' };
    const fifth = { ...rule, dayOfWeek: 1, weeksOfMonth: [5], startsOn: '2026-03-01' };
    expect(rulesOverlap(editing, fifth, TZ)).toBe(true); // sin "hoy", mira desde marzo
    expect(rulesOverlap(editing, fifth, TZ, '2026-12-13')).toBe(false);
  });

  it('cruzando la medianoche pueden tardar más de un año en cruzarse', () => {
    // Domingo 23:00 a 01:00 del 5º domingo contra lunes 00:00 del 1º lunes: solo chocan si ese domingo es el último
    // día del mes. Entre el 30/6/2030 y el 31/8/2031 no hay ninguno.
    const sunday = {
      ...rule,
      dayOfWeek: 0,
      startMinute: 23 * 60,
      durationMinutes: 120,
      weeksOfMonth: [5],
      startsOn: '2030-07-01',
    };
    const monday = { ...rule, dayOfWeek: 1, startMinute: 0, weeksOfMonth: [1], startsOn: '2030-07-01' };
    expect(rulesOverlap(sunday, monday, TZ)).toBe(true);
  });

  it('el 5º martes contra uno que termina antes del próximo 5º martes → no se pisan', () => {
    const fifth = { ...rule, weeksOfMonth: [5], startsOn: '2027-01-01' };
    expect(rulesOverlap(fifth, { ...rule, startsOn: '2027-01-01', endsOn: '2027-03-28' }, TZ)).toBe(false);
  });

  it('vigencias que no se cruzan → no se pisan', () => {
    expect(rulesOverlap({ ...rule, endsOn: '2026-12-31' }, { ...rule, startsOn: '2027-01-01' }, TZ)).toBe(false);
  });

  it('vigencias que se cruzan sin ningún día en común → no se pisan', () => {
    // A: último martes el 8/12 (termina el lunes 14). B: arranca el domingo 13, primer martes el 15/12.
    expect(rulesOverlap({ ...rule, endsOn: '2026-12-14' }, { ...rule, startsOn: '2026-12-13' }, TZ)).toBe(false);
  });

  it('la última noche de uno se pisa con la primera madrugada del otro', () => {
    // A: sábados 23:00 por 2 h, último el sábado 12/12 (termina el domingo 13 a la 01:00). B: domingos 00:30 desde el 13.
    const sat = { ...rule, dayOfWeek: 6, startMinute: 23 * 60, durationMinutes: 120, endsOn: '2026-12-12' };
    const sun = { ...rule, dayOfWeek: 0, startMinute: 30, durationMinutes: 60, startsOn: '2026-12-13' };
    expect(rulesOverlap(sat, sun, TZ)).toBe(true);
    expect(rulesOverlap(sun, sat, TZ)).toBe(true);
  });

  it('un turno fijo que empieza meses después igual choca con uno sin fecha de fin', () => {
    expect(rulesOverlap(rule, { ...rule, startsOn: '2027-06-01', startMinute: 21 * 60 + 30 }, TZ)).toBe(true);
  });

  it('el sábado de noche se pisa con el domingo de madrugada (semana circular)', () => {
    const sat = { ...rule, dayOfWeek: 6, startMinute: 23 * 60, durationMinutes: 120 };
    const sun = { ...rule, dayOfWeek: 0, startMinute: 30, durationMinutes: 60 };
    expect(rulesOverlap(sat, sun, TZ)).toBe(true);
    expect(rulesOverlap(sun, sat, TZ)).toBe(true);
  });
});

describe('clashMessage', () => {
  const booking: Clash = {
    type: 'booking',
    bookingId: 'b1',
    startsAt: at('2026-12-08', '21:00').toISOString(),
    endsAt: at('2026-12-08', '22:00').toISOString(),
    customerName: 'Juan',
    blockReason: null,
  };

  it('nombra el turno con el que choca', () => {
    expect(clashMessage([booking], TZ)).toBe('Choca con el turno de Juan del martes 8/12 a las 21:00.');
  });

  it('un bloqueo dice el horario y el motivo, y cuenta los demás choques', () => {
    const block: Clash = { ...booking, type: 'block', customerName: null, blockReason: 'Torneo' };
    expect(clashMessage([block, booking, booking], TZ)).toBe(
      'Choca con el bloqueo del martes 8/12 de 21:00 a 22:00 (Torneo). Hay 2 choques más.',
    );
  });

  it('un turno fijo se nombra por su etiqueta o por el cliente', () => {
    const fixed: Clash = {
      type: 'recurring',
      recurringBookingId: 'r1',
      dayOfWeek: 2,
      startMinute: 21 * 60,
      durationMinutes: 60,
      weeksOfMonth: [1, 2, 3, 4, 5],
      label: null,
      customerName: 'Pedro',
    };
    expect(clashMessage([fixed], TZ)).toBe('Choca con el turno fijo de Pedro (martes 21:00).');
  });

  it('un turno fijo de algunas semanas dice cuáles', () => {
    const fixed: Clash = {
      type: 'recurring',
      recurringBookingId: 'r1',
      dayOfWeek: 1,
      startMinute: 18 * 60,
      durationMinutes: 60,
      weeksOfMonth: [2, 3],
      label: 'Los del laburo',
      customerName: 'Pedro',
    };
    expect(clashMessage([fixed], TZ)).toBe('Choca con el turno fijo de Los del laburo (2º y 3º lunes 18:00).');
  });
});
