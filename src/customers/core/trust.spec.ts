import { activeLimitFor, activeStrikes, customerTier, type NoShow, type TrustHistory } from './trust';

const now = new Date('2026-12-01T12:00:00-03:00');
const daysAgo = (n: number) => new Date(now.getTime() - n * 24 * 3600_000);
/** "No vino" marcado el mismo día del turno. */
const noShow = (d: number): NoShow => ({ startsAt: daysAgo(d), markedAt: daysAgo(d) });

const history = (h: Partial<TrustHistory> = {}): TrustHistory => ({
  trustOverride: null,
  strikesClearedAt: null,
  noShows: [],
  lastAttendedStart: null,
  ...h,
});

describe('customerTier', () => {
  it('un número que nunca jugó es nuevo', () => {
    expect(customerTier(history(), now)).toBe('new');
  });

  it('jugó un turno sin faltar: conocido', () => {
    expect(customerTier(history({ lastAttendedStart: daysAgo(10) }), now)).toBe('known');
  });

  it('un "no vino" después de su último turno jugado lo devuelve a nuevo', () => {
    expect(customerTier(history({ lastAttendedStart: daysAgo(10), noShows: [noShow(2)] }), now)).toBe('new');
  });

  it('si vuelve a jugar después del "no vino", es conocido otra vez', () => {
    expect(customerTier(history({ noShows: [noShow(10)], lastAttendedStart: daysAgo(2) }), now)).toBe('known');
  });

  it('dos "no vino" en 90 días: bloqueado, aunque haya jugado después', () => {
    const h = history({ noShows: [noShow(40), noShow(5)], lastAttendedStart: daysAgo(1) });
    expect(customerTier(h, now)).toBe('blocked');
  });

  it('un "no vino" de un turno de hace más de 90 días no cuenta', () => {
    const h = history({ noShows: [noShow(91), noShow(5)], lastAttendedStart: daysAgo(30) });
    expect(activeStrikes(h, now)).toHaveLength(1);
    expect(customerTier(h, now)).toBe('new');
  });

  it('el club lo desbloqueó: los "no vino" marcados antes ya no cuentan', () => {
    const h = history({
      noShows: [noShow(40), noShow(5)],
      lastAttendedStart: daysAgo(60),
      strikesClearedAt: daysAgo(1),
    });
    expect(customerTier(h, now)).toBe('known');
  });

  it('un "no vino" marcado DESPUÉS del desbloqueo cuenta, aunque el turno sea anterior', () => {
    const lateMark: NoShow = { startsAt: daysAgo(3), markedAt: daysAgo(0.5) };
    const h = history({ noShows: [noShow(40), lateMark], strikesClearedAt: daysAgo(1) });
    expect(activeStrikes(h, now)).toEqual([lateMark]);
  });

  it('dato viejo sin fecha de marcado: usa el horario del turno', () => {
    const h = history({ noShows: [{ startsAt: daysAgo(5), markedAt: null }], strikesClearedAt: daysAgo(1) });
    expect(activeStrikes(h, now)).toHaveLength(0);
  });

  it('desbloqueado sin turnos jugados: nuevo', () => {
    const h = history({ noShows: [noShow(40), noShow(5)], strikesClearedAt: daysAgo(1) });
    expect(customerTier(h, now)).toBe('new');
  });

  it('la marca manual del club pisa el cálculo', () => {
    expect(customerTier(history({ trustOverride: 'trusted', noShows: [noShow(3), noShow(2)] }), now)).toBe('trusted');
    expect(customerTier(history({ trustOverride: 'blocked', lastAttendedStart: daysAgo(10) }), now)).toBe('blocked');
  });
});

describe('activeLimitFor', () => {
  const club = { maxActiveBookingsNew: 2, maxActiveBookingsKnown: 7 };

  it('usa el tope de cada nivel', () => {
    expect(activeLimitFor('new', club)).toBe(2);
    expect(activeLimitFor('known', club)).toBe(7);
    expect(activeLimitFor('trusted', club)).toBeNull();
    expect(activeLimitFor('blocked', club)).toBe(0);
  });
});
