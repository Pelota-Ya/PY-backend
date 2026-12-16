import { localToInstant } from '@/availability/core/local-time';
import { affectedBy, blockWindows, type CourtSchedule, clipWindows, daysInRange } from './block-range';

const TZ = 'America/Argentina/Buenos_Aires';
const at = (date: string, hhmm: string) =>
  localToInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);
const h = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const allWeek = (from: string, to: string) =>
  [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, startMinute: h(from), endMinute: h(to) }));
const show = (ws: { courtId: string; date: string; startsAt: Date; endsAt: Date }[]) =>
  ws.map((w) => `${w.courtId} ${w.date} ${w.startsAt.toISOString()}–${w.endsAt.toISOString()}`);

// Sábado 19/12/2026.
const SAT = '2026-12-19';
const futbol: CourtSchedule = { courtId: 'f1', rules: allWeek('09:00', '23:00') };

describe('daysInRange', () => {
  it('cuenta las dos puntas', () => {
    expect(daysInRange('2026-12-19', '2026-12-21')).toBe(3);
    expect(daysInRange('2026-12-19', '2026-12-19')).toBe(1);
    expect(daysInRange('2026-12-30', '2027-01-02')).toBe(4);
  });
});

describe('blockWindows', () => {
  it('todo el día = horario de la cancha, una ventana por cancha y por día', () => {
    const padel: CourtSchedule = { courtId: 'p1', rules: allWeek('08:00', '22:00') };
    const ws = blockWindows([futbol, padel], { fromDate: SAT, toDate: '2026-12-20', hours: null }, TZ);
    expect(ws).toHaveLength(4);
    expect(ws[0]).toEqual({ courtId: 'f1', date: SAT, startsAt: at(SAT, '09:00'), endsAt: at(SAT, '23:00') });
    expect(ws[1]).toEqual({ courtId: 'p1', date: SAT, startsAt: at(SAT, '08:00'), endsAt: at(SAT, '22:00') });
  });

  it('con franjas partidas cubre desde la primera hasta la última (el hueco del medio está cerrado igual)', () => {
    const split: CourtSchedule = {
      courtId: 'f1',
      rules: [
        { dayOfWeek: 6, startMinute: h('09:00'), endMinute: h('13:00') },
        { dayOfWeek: 6, startMinute: h('17:00'), endMinute: h('23:00') },
      ],
    };
    const [w] = blockWindows([split], { fromDate: SAT, toDate: SAT, hours: null }, TZ);
    expect([w.startsAt, w.endsAt]).toEqual([at(SAT, '09:00'), at(SAT, '23:00')]);
  });

  it('una franja que cruza la medianoche termina al día siguiente; el primer día suma lo que queda de la noche anterior', () => {
    const night: CourtSchedule = { courtId: 'f1', rules: allWeek('18:00', '02:00') };
    const ws = blockWindows([night], { fromDate: SAT, toDate: SAT, hours: null }, TZ);
    expect(ws.map((w) => [w.startsAt, w.endsAt])).toEqual([
      [at(SAT, '00:00'), at(SAT, '02:00')],
      [at(SAT, '18:00'), at('2026-12-20', '02:00')],
    ]);
    expect(ws.every((w) => w.date === SAT)).toBe(true);
  });

  it('varios días con franja nocturna: las ventanas no se pisan (la noche la cubre el día anterior)', () => {
    const night: CourtSchedule = { courtId: 'f1', rules: allWeek('18:00', '02:00') };
    const ws = blockWindows([night], { fromDate: SAT, toDate: '2026-12-21', hours: null }, TZ);
    expect(ws).toHaveLength(4);
    for (let i = 1; i < ws.length; i++) expect(ws[i].startsAt >= ws[i - 1].endsAt).toBe(true);
  });

  it('con horario después de medianoche bloquea lo que sigue de la jornada anterior', () => {
    const night: CourtSchedule = { courtId: 'f1', rules: allWeek('18:00', '02:00') };
    const ws = blockWindows(
      [night],
      { fromDate: SAT, toDate: '2026-12-20', hours: { startMinute: h('00:00'), endMinute: h('02:00') } },
      TZ,
    );
    expect(ws.map((w) => [w.startsAt, w.endsAt])).toEqual([
      [at(SAT, '00:00'), at(SAT, '02:00')],
      [at('2026-12-20', '00:00'), at('2026-12-20', '02:00')],
    ]);
  });

  it('el día que la cancha está cerrada no da ventana', () => {
    const weekdays: CourtSchedule = {
      courtId: 'f1',
      rules: [1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, startMinute: h('18:00'), endMinute: h('23:00') })),
    };
    const ws = blockWindows([weekdays], { fromDate: SAT, toDate: '2026-12-21', hours: null }, TZ);
    expect(ws.map((w) => w.date)).toEqual(['2026-12-21']);
  });

  it('con horario: lo recorta al horario de la cancha', () => {
    const ws = blockWindows(
      [futbol],
      { fromDate: SAT, toDate: SAT, hours: { startMinute: h('18:00'), endMinute: h('02:00') } },
      TZ,
    );
    expect(show(ws)).toEqual(
      show([{ courtId: 'f1', date: SAT, startsAt: at(SAT, '18:00'), endsAt: at(SAT, '23:00') }]),
    );
  });

  it('con horario fuera de las franjas no da ventana', () => {
    expect(
      blockWindows(
        [futbol],
        { fromDate: SAT, toDate: SAT, hours: { startMinute: h('06:00'), endMinute: h('08:00') } },
        TZ,
      ),
    ).toEqual([]);
  });

  it('horario nocturno sobre una franja nocturna', () => {
    const night: CourtSchedule = { courtId: 'f1', rules: allWeek('18:00', '02:00') };
    const [w] = blockWindows(
      [night],
      { fromDate: SAT, toDate: SAT, hours: { startMinute: h('22:00'), endMinute: h('01:00') } },
      TZ,
    );
    expect([w.startsAt, w.endsAt]).toEqual([at(SAT, '22:00'), at('2026-12-20', '01:00')]);
  });
});

describe('clipWindows', () => {
  const day = blockWindows([futbol], { fromDate: SAT, toDate: SAT, hours: null }, TZ);

  it('hoy arranca en el próximo cuarto de hora', () => {
    const [w] = clipWindows(day, [], at(SAT, '14:07'));
    expect(w.startsAt).toEqual(at(SAT, '14:15'));
    expect(w.endsAt).toEqual(at(SAT, '23:00'));
  });

  it('en un cuarto de hora exacto arranca ahí', () => {
    expect(clipWindows(day, [], at(SAT, '14:00'))[0].startsAt).toEqual(at(SAT, '14:00'));
  });

  it('un día que ya terminó no da ventana', () => {
    expect(clipWindows(day, [], at(SAT, '23:30'))).toEqual([]);
  });

  it('parte la ventana alrededor de un bloqueo existente o un turno que ya empezó', () => {
    const keep = [
      { courtId: 'f1', startsAt: at(SAT, '14:00'), endsAt: at(SAT, '15:00') },
      { courtId: 'f1', startsAt: at(SAT, '20:00'), endsAt: at(SAT, '21:00') },
      { courtId: 'otra', startsAt: at(SAT, '10:00'), endsAt: at(SAT, '11:00') },
    ];
    const ws = clipWindows(day, keep, at(SAT, '08:00'));
    expect(ws.map((w) => [w.startsAt, w.endsAt])).toEqual([
      [at(SAT, '09:00'), at(SAT, '14:00')],
      [at(SAT, '15:00'), at(SAT, '20:00')],
      [at(SAT, '21:00'), at(SAT, '23:00')],
    ]);
  });

  it('lo que tapa toda la ventana la deja vacía', () => {
    const keep = [{ courtId: 'f1', startsAt: at(SAT, '08:00'), endsAt: at('2026-12-20', '00:00') }];
    expect(clipWindows(day, keep, at(SAT, '08:00'))).toEqual([]);
  });
});

describe('affectedBy', () => {
  const ws = blockWindows(
    [futbol],
    { fromDate: SAT, toDate: SAT, hours: { startMinute: h('18:00'), endMinute: h('23:00') } },
    TZ,
  );

  it('solo los de la misma cancha que se pisan (intervalos semiabiertos)', () => {
    const items = [
      { id: 'a', courtId: 'f1', startsAt: at(SAT, '17:00'), endsAt: at(SAT, '18:00') },
      { id: 'b', courtId: 'f1', startsAt: at(SAT, '17:30'), endsAt: at(SAT, '18:30') },
      { id: 'c', courtId: 'f1', startsAt: at(SAT, '21:00'), endsAt: at(SAT, '22:00') },
      { id: 'd', courtId: 'p1', startsAt: at(SAT, '21:00'), endsAt: at(SAT, '22:00') },
    ];
    expect(affectedBy(ws, items).map((i) => i.id)).toEqual(['b', 'c']);
  });
});
