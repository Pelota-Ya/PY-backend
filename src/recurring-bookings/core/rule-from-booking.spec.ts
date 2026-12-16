import { localToInstant } from '@/availability/core/local-time';
import { occurrencesBetween } from '../occurrences';
import { isOccurrenceOf, ruleFromBooking } from './rule-from-booking';

const TZ = 'America/Argentina/Buenos_Aires';

describe('ruleFromBooking', () => {
  it('martes 21:00 de 60 min en la hora del club (00:00 UTC del miércoles)', () => {
    const startsAt = localToInstant('2026-12-08', 21 * 60, TZ);
    expect(startsAt.toISOString()).toBe('2026-12-09T00:00:00.000Z');
    expect(ruleFromBooking({ startsAt, endsAt: new Date(startsAt.getTime() + 3600_000) }, TZ)).toEqual({
      dayOfWeek: 2,
      startMinute: 1260,
      durationMinutes: 60,
      weeksOfMonth: [1, 2, 3, 4, 5],
      startsOn: '2026-12-08',
      endsOn: null,
    });
  });

  it('una reserva de las 00:30 es de los miércoles, no de los martes', () => {
    const startsAt = localToInstant('2026-12-09', 30, TZ);
    const rule = ruleFromBooking({ startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) }, TZ);
    expect(rule).toMatchObject({ dayOfWeek: 3, startMinute: 30, durationMinutes: 90, startsOn: '2026-12-09' });
  });

  it('la primera fecha del turno fijo es exactamente la reserva', () => {
    const startsAt = localToInstant('2026-12-12', 19 * 60 + 30, TZ);
    const endsAt = new Date(startsAt.getTime() + 90 * 60_000);
    const [first] = occurrencesBetween(ruleFromBooking({ startsAt, endsAt }, TZ), '2026-12-12', 7, TZ);
    expect([first.startsAt, first.endsAt]).toEqual([startsAt, endsAt]);
  });

  it('una reserva que termina a la medianoche dura lo que dice', () => {
    const startsAt = localToInstant('2026-12-08', 23 * 60, TZ);
    const rule = ruleFromBooking({ startsAt, endsAt: localToInstant('2026-12-09', 0, TZ) }, TZ);
    expect(rule.durationMinutes).toBe(60);
  });
});

describe('isOccurrenceOf', () => {
  const at = (date: string, minute: number, minutes = 60) => ({
    startsAt: localToInstant(date, minute, TZ),
    endsAt: localToInstant(date, minute + minutes, TZ),
  });
  const rule = ruleFromBooking(at('2026-12-08', 21 * 60), TZ);

  it('la misma hora otro martes es una fecha del turno fijo', () => {
    expect(isOccurrenceOf(rule, at('2026-12-15', 21 * 60), TZ)).toBe(true);
  });

  it('otra hora, otra duración, otro día o antes de que empiece, no', () => {
    expect(isOccurrenceOf(rule, at('2026-12-15', 20 * 60), TZ)).toBe(false);
    expect(isOccurrenceOf(rule, at('2026-12-15', 21 * 60, 90), TZ)).toBe(false);
    expect(isOccurrenceOf(rule, at('2026-12-16', 21 * 60), TZ)).toBe(false);
    expect(isOccurrenceOf(rule, at('2026-12-01', 21 * 60), TZ)).toBe(false);
  });

  it('un martes de una semana del mes que no le toca, no', () => {
    const firstTwo = { ...rule, weeksOfMonth: [1, 2] };
    expect(isOccurrenceOf(firstTwo, at('2026-12-08', 21 * 60), TZ)).toBe(true); // 2º martes
    expect(isOccurrenceOf(firstTwo, at('2026-12-15', 21 * 60), TZ)).toBe(false); // 3º martes
  });
});
