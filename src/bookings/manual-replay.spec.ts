import { classifyReplay, replayError, type ReplayInput } from './manual-replay';

const TZ = 'America/Argentina/Buenos_Aires';
const startsAt = new Date('2026-12-05T21:00:00-03:00');
const endsAt = new Date('2026-12-05T22:00:00-03:00');
const saved = {
  kind: 'booking' as const,
  courtId: 'c1',
  startsAt,
  endsAt,
  status: 'confirmed' as const,
  price: 30000,
  blockReason: null,
  customer: { name: 'Juan Pérez', phoneE164: '+5491164000077' },
};
// Lo que manda el panel: el celular como lo escribió el encargado, el nombre con espacios de más.
const input: ReplayInput = {
  kind: 'booking',
  courtId: 'c1',
  startsAt: new Date(startsAt),
  endsAt: new Date(endsAt),
  customerName: ' Juan Pérez ',
  customerPhone: '11 6400-0077',
  price: 30000,
};

describe('alta manual repetida con la misma clave', () => {
  it('el mismo pedido otra vez (aunque el celular venga escrito distinto): same', () => {
    expect(classifyReplay(saved, input)).toBe('same');
    expect(classifyReplay(saved, { ...input, price: undefined })).toBe('same');
  });

  it('otra cancha, otro horario, otra duración u otro tipo: moved', () => {
    expect(classifyReplay(saved, { ...input, courtId: 'c2' })).toBe('moved');
    expect(classifyReplay(saved, { ...input, startsAt: new Date('2026-12-05T20:00:00-03:00') })).toBe('moved');
    expect(classifyReplay(saved, { ...input, endsAt: new Date('2026-12-05T23:00:00-03:00') })).toBe('moved');
    expect(classifyReplay(saved, { ...input, kind: 'block' })).toBe('moved');
  });

  it('mismo lugar pero corrigió el celular, el nombre o el precio: changed', () => {
    expect(classifyReplay(saved, { ...input, customerPhone: '11 6400-0078' })).toBe('changed');
    expect(classifyReplay(saved, { ...input, customerName: 'Juan Perez' })).toBe('changed');
    expect(classifyReplay(saved, { ...input, price: 25000 })).toBe('changed');
  });

  it('en un bloqueo, otro motivo: changed', () => {
    const block = { ...saved, kind: 'block' as const, price: null, customer: null, blockReason: 'Lluvia' };
    const again: ReplayInput = { kind: 'block', courtId: 'c1', startsAt, endsAt, blockReason: 'Lluvia' };
    expect(classifyReplay(block, again)).toBe('same');
    expect(classifyReplay(block, { ...again, blockReason: 'Torneo' })).toBe('changed');
  });

  it('si después la cancelaron: cancelled, aunque el pedido sea el mismo', () => {
    expect(classifyReplay({ ...saved, status: 'cancelled' }, input)).toBe('cancelled');
  });

  it('los avisos dicen dónde quedó guardado, en la hora del club', () => {
    const moved = replayError('moved', saved, 'Cancha 1', TZ);
    expect(moved.getStatus()).toBe(409);
    expect(moved.getResponse()).toMatchObject({
      code: 'ALREADY_SAVED',
      message: 'Este turno ya se había guardado en Cancha 1, el 05/12 a las 21:00. Revisalo en la agenda.',
    });
    expect(replayError('changed', saved, 'Cancha 1', TZ).message).toBe(
      'Este turno ya se había guardado en Cancha 1, el 05/12 a las 21:00 con otros datos. Revisalo en la agenda.',
    );
    expect(replayError('cancelled', saved, 'Cancha 1', TZ).getResponse()).toMatchObject({
      code: 'SAVED_THEN_CANCELLED',
      message:
        'Este turno se había guardado en Cancha 1, el 05/12 a las 21:00, pero después lo cancelaron. Si lo querés, guardalo de nuevo.',
    });
    expect(replayError('moved', { ...saved, kind: 'block' }, 'Pádel', TZ).message).toMatch(/^Este bloqueo ya se/);
  });
});
