import { instantToLocalDate } from './local-time';
import { buildSlots, overlaps, type PriceRuleInput } from './slots';

const TZ = 'America/Argentina/Buenos_Aires';
// Martes 1/12/2026. "Ahora" = lunes 30/11 al mediodía: todo el martes está en el futuro.
const DATE = '2026-12-01';
const TUESDAY = 2;
const NOW = new Date('2026-11-30T12:00:00-03:00');

const rule = (start: string, end: string, price = 38000, dayOfWeek = TUESDAY): PriceRuleInput => {
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  return { dayOfWeek, startMinute: toMin(start), endMinute: toMin(end), price };
};
const hhmm = (d: Date) =>
  new Intl.DateTimeFormat('es-AR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
const at = (localHHmm: string, date = DATE) => new Date(`${date}T${localHHmm}:00-03:00`);
const base = { date: DATE, timezone: TZ, busy: [], now: NOW, minLeadMinutes: 30 };

describe('buildSlots', () => {
  it.each([
    ['cancha de 60 min, franja 18 a 23', [rule('18:00', '23:00')], 60, ['18:00', '19:00', '20:00', '21:00', '22:00']],
    [
      'cancha de 90 min, franja 18 a 23 (el de 22:30 no entra)',
      [rule('18:00', '23:00')],
      90,
      ['18:00', '19:30', '21:00'],
    ],
    ['franja que cruza la medianoche (22 a 02)', [rule('22:00', '02:00')], 60, ['22:00', '23:00', '00:00', '01:00']],
    [
      'dos franjas con un hueco cerrado al medio',
      [rule('09:00', '12:00'), rule('17:00', '19:00')],
      60,
      ['09:00', '10:00', '11:00', '17:00', '18:00'],
    ],
    ['franja de otro día no aparece', [rule('18:00', '20:00', 38000, 3)], 60, []],
  ])('%s', (_, rules, slotMinutes, expected) => {
    expect(buildSlots({ ...base, rules, slotMinutes }).map((s) => hhmm(s.startsAt))).toEqual(expected);
  });

  it('los turnos después de medianoche caen en el día siguiente (UTC y local)', () => {
    const slots = buildSlots({ ...base, rules: [rule('23:00', '01:00')], slotMinutes: 60 });
    expect(instantToLocalDate(slots[1].startsAt, TZ)).toBe('2026-12-02');
    expect(slots[1].startsAt.toISOString()).toBe('2026-12-02T03:00:00.000Z');
  });

  it('el precio es el de la franja donde empieza el turno', () => {
    const slots = buildSlots({
      ...base,
      rules: [rule('17:00', '18:00', 30000), rule('18:00', '20:00', 38000)],
      slotMinutes: 60,
    });
    expect(slots.map((s) => s.price)).toEqual([30000, 38000, 38000]);
  });

  it('marca ocupado lo que se pisa con una reserva y deja libre lo contiguo', () => {
    const slots = buildSlots({
      ...base,
      rules: [rule('19:00', '22:00')],
      slotMinutes: 60,
      busy: [{ startsAt: at('20:00'), endsAt: at('21:00') }],
    });
    expect(slots.map((s) => [hhmm(s.startsAt), s.available])).toEqual([
      ['19:00', true],
      ['20:00', false],
      ['21:00', true],
    ]);
  });

  it('un bloqueo de 90 min ocupa los dos turnos de 60 que toca', () => {
    const slots = buildSlots({
      ...base,
      rules: [rule('19:00', '22:00')],
      slotMinutes: 60,
      busy: [{ startsAt: at('19:30'), endsAt: at('21:00') }],
    });
    expect(slots.map((s) => s.available)).toEqual([false, false, true]);
  });

  it('no ofrece turnos que empiezan antes de la anticipación mínima', () => {
    const now = at('19:45');
    const slots = buildSlots({ ...base, now, rules: [rule('19:00', '22:00')], slotMinutes: 60 });
    // 20:00 empieza en 15 min (< 30) → no disponible; 21:00 sí.
    expect(slots.map((s) => [hhmm(s.startsAt), s.available])).toEqual([
      ['19:00', false],
      ['20:00', false],
      ['21:00', true],
    ]);
  });

  it('dice por qué no está disponible: ocupado, ya empezó o muy encima de la hora (para "llamá al club")', () => {
    const now = at('19:45');
    const slots = buildSlots({
      ...base,
      now,
      rules: [rule('18:00', '23:00')],
      slotMinutes: 60,
      busy: [
        { startsAt: at('18:00'), endsAt: at('19:00') },
        { startsAt: at('22:00'), endsAt: at('23:00') },
      ],
    });
    expect(slots.map((s) => [hhmm(s.startsAt), s.unavailable])).toEqual([
      ['18:00', 'taken'], // ocupado gana aunque ya haya pasado
      ['19:00', 'past'],
      ['20:00', 'too_soon'], // empieza en 15 min (< 30): se reserva llamando
      ['21:00', null],
      ['22:00', 'taken'],
    ]);
    expect(slots.every((s) => s.available === (s.unavailable === null))).toBe(true);
  });

  it('expresa los instantes en UTC correctos (las 21:00 de Argentina son las 00:00 UTC)', () => {
    const run = () =>
      buildSlots({ ...base, rules: [rule('21:00', '23:00')], slotMinutes: 60 }).map((s) => s.startsAt.toISOString());
    expect(run()).toEqual(['2026-12-02T00:00:00.000Z', '2026-12-02T01:00:00.000Z']);
  });
});

describe('overlaps', () => {
  it.each([
    ['20-21 y 21-22 no se pisan', ['20:00', '21:00'], ['21:00', '22:00'], false],
    ['20-21:30 y 21-22 se pisan', ['20:00', '21:30'], ['21:00', '22:00'], true],
    ['uno contiene al otro', ['19:00', '23:00'], ['20:00', '21:00'], true],
  ])('%s', (_, a, b, expected) => {
    expect(overlaps({ startsAt: at(a[0]), endsAt: at(a[1]) }, { startsAt: at(b[0]), endsAt: at(b[1]) })).toBe(expected);
  });
});

describe('carryOverMinutes y addLocalDays', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { carryOverMinutes, addLocalDays } = require('./local-time') as typeof import('./local-time');
  it('una franja 18–01 deja 60 minutos de la jornada después de medianoche', () => {
    expect(carryOverMinutes([rule('18:00', '01:00')], TUESDAY)).toBe(60);
  });
  it('sin franjas nocturnas no hay arrastre', () => {
    expect(carryOverMinutes([rule('09:00', '23:00')], TUESDAY)).toBe(0);
  });
  it('addLocalDays cruza meses y años', () => {
    expect(addLocalDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addLocalDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});
