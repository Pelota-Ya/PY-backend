import type { ConfirmError, VisitEventName } from './events';
import { biggestLoss, computeFunnel, countDevices, countSteps, type VisitLog } from './funnel';

const visit = (...events: (VisitEventName | ConfirmError)[]): VisitLog => {
  const errors = ['bad_phone', 'slot_taken'];
  return events.map((e) =>
    errors.includes(e)
      ? { name: 'confirm_error', detail: e as ConfirmError }
      : { name: e as VisitEventName, detail: null },
  );
};
const counts = (visits: VisitLog[]) => computeFunnel(visits).steps.map((s) => s.visits);
const FULL = visit('club_view', 'slot_selected', 'confirm_view', 'confirm_tapped', 'booked');

describe('embudo de reserva', () => {
  it('cada paso cuenta a los que llegaron hasta ahí o más allá', () => {
    expect(counts([FULL, visit('club_view'), visit('club_view', 'slot_selected')])).toEqual([3, 2, 1, 1, 1]);
  });

  it('una visita sin el primer paso (llegó a confirmar directo) también cuenta en él', () => {
    expect(counts([visit('confirm_view')])).toEqual([1, 1, 1, 0, 0]);
  });

  it('las visitas viejas, con "entró a los horarios", cuentan como que abrieron el link', () => {
    expect(counts([visit('times_view'), visit('club_view', 'times_view', 'slot_selected')])).toEqual([2, 1, 0, 0, 0]);
  });

  it('volver atrás no resta, y reservar dos veces en la misma visita cuenta una', () => {
    const f = computeFunnel([visit('club_view', 'confirm_view', 'went_back', 'club_view', 'booked', 'booked')]);
    expect(f.steps.at(-1)).toEqual({ step: 'booked', visits: 1 });
    expect(f.measuredBookings).toBe(2);
  });

  it('una visita de la que solo llegó un toque suelto cuenta como que abrió el link', () => {
    expect(counts([visit('call_tapped')])).toEqual([1, 0, 0, 0, 0]);
  });

  it('dice en qué paso se quedó más gente', () => {
    const steps = countSteps([
      { step: 1, visits: 2 },
      { step: 2, visits: 5 },
      { step: 5, visits: 3 },
    ]);
    expect(biggestLoss(steps)).toEqual({ step: 'slot_selected', lost: 5 });
    expect(biggestLoss(countSteps([{ step: 5, visits: 3 }]))).toBeNull();
  });

  it('un motivo repetido cuenta una vez por visita, y separa a los que no reservaron', () => {
    const f = computeFunnel([
      visit('club_view', 'no_slots', 'day_changed', 'no_slots'),
      visit('confirm_tapped', 'bad_phone', 'confirm_tapped', 'bad_phone', 'confirm_tapped', 'booked'),
      visit('confirm_tapped', 'bad_phone'),
    ]);
    expect(f.reasons).toEqual([
      { name: 'bad_phone', visits: 2, lost: 1 },
      { name: 'no_slots', visits: 1, lost: 1 },
    ]);
  });

  it('los contactos van aparte: quizás reservó por teléfono', () => {
    const f = computeFunnel([visit('club_view', 'call_tapped', 'call_tapped'), visit('club_view')]);
    expect(f.contacts).toEqual([{ name: 'call_tapped', visits: 1, lost: 1 }]);
  });

  it('junta los recorridos iguales aunque cambie cuántas veces repitió lo mismo', () => {
    const f = computeFunnel([
      visit('club_view', 'day_changed', 'day_changed'),
      visit('club_view', 'day_changed', 'day_changed', 'day_changed'),
      visit('club_view'),
      FULL,
    ]);
    expect(f.paths.left).toEqual([
      {
        steps: [
          { name: 'club_view', detail: null, repeated: false },
          { name: 'day_changed', detail: null, repeated: true },
        ],
        visits: 2,
      },
      { steps: [{ name: 'club_view', detail: null, repeated: false }], visits: 1 },
    ]);
    expect(f.paths.booked).toHaveLength(1);
  });

  it('lo de la cuenta, después de reservar, no separa recorridos iguales', () => {
    const f = computeFunnel([FULL, [...FULL, ...visit('account_offer_view', 'account_offer_tapped', 'account_ready')]]);
    expect(f.paths.booked).toHaveLength(1);
    expect(f.paths.booked[0].visits).toBe(2);
    expect(JSON.stringify(f.paths)).not.toMatch(/account_/);
  });

  it('sin visitas da todo en cero', () => {
    expect(computeFunnel([])).toMatchObject({ visits: 0, biggestLoss: null, reasons: [], contacts: [] });
    expect(counts([])).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('por dispositivo', () => {
  it('siempre da celular y computadora, en ese orden, con cero si no hubo visitas', () => {
    expect(countDevices([{ device: 'desktop', visits: 2, booked: 1, bookings: 1 }])).toEqual([
      { device: 'mobile', visits: 0, booked: 0, bookings: 0 },
      { device: 'desktop', visits: 2, booked: 1, bookings: 1 },
    ]);
    expect(countDevices([]).map((d) => d.device)).toEqual(['mobile', 'desktop']);
  });
});
