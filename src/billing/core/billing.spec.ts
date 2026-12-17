import { addLocalMonths, billingStatus, nextPeriod, type PaymentPeriod } from './billing';

const paid = (periodFrom: string, periodTo: string): PaymentPeriod => ({ periodFrom, periodTo });

describe('addLocalMonths', () => {
  it.each([
    ['mismo día del mes siguiente', '2027-01-15', '2027-02-15'],
    ['cruza el año', '2026-12-20', '2027-01-20'],
    ['31 de enero → último día de febrero', '2027-01-31', '2027-02-28'],
    ['año bisiesto', '2028-01-31', '2028-02-29'],
  ])('%s', (_, from, expected) => {
    expect(addLocalMonths(from, 1)).toBe(expected);
  });
});

describe('nextPeriod', () => {
  it.each<[string, string | null, PaymentPeriod[], string, PaymentPeriod]>([
    ['sin prueba ni pagos: arranca el día que pagó', null, [], '2027-01-10', paid('2027-01-10', '2027-02-10')],
    [
      'en prueba: arranca al día siguiente de que termina',
      '2027-01-15',
      [],
      '2027-01-05',
      paid('2027-01-16', '2027-02-16'),
    ],
    [
      'pago tarde: arranca en el vencimiento, no gana días',
      '2027-01-15',
      [],
      '2027-01-20',
      paid('2027-01-16', '2027-02-16'),
    ],
    [
      'pago adelantado: se suma después del último pago',
      '2027-01-15',
      [paid('2027-01-16', '2027-02-16')],
      '2027-02-01',
      paid('2027-02-16', '2027-03-16'),
    ],
    [
      'un pago anulado en el medio: el nuevo pago llena ese hueco',
      '2027-01-15',
      [paid('2027-02-16', '2027-03-16')],
      '2027-02-20',
      paid('2027-01-16', '2027-02-16'),
    ],
  ])('%s', (_, trialEndsOn, payments, paidOn, expected) => {
    expect(nextPeriod(trialEndsOn, payments, paidOn)).toEqual(expected);
  });
});

it('sin prueba, anular el primer pago deja ese mes para el próximo', () => {
  const voided = [paid('2027-01-10', '2027-02-10')];
  expect(nextPeriod(null, [paid('2027-02-10', '2027-03-10')], '2027-01-20', voided)).toEqual(
    paid('2027-01-10', '2027-02-10'),
  );
  expect(nextPeriod(null, [], '2027-01-20', voided)).toEqual(paid('2027-01-10', '2027-02-10'));
});

describe('billingStatus', () => {
  it.each<[string, string | null, PaymentPeriod[], string, ReturnType<typeof billingStatus>]>([
    ['sin nada cargado', null, [], '2027-01-10', { state: 'none', dueOn: null, daysLeft: null }],
    ['en prueba', '2027-01-15', [], '2027-01-05', { state: 'trial', dueOn: '2027-01-15', daysLeft: 10 }],
    ['último día de prueba', '2027-01-15', [], '2027-01-15', { state: 'trial', dueOn: '2027-01-15', daysLeft: 0 }],
    ['vencida la prueba', '2027-01-15', [], '2027-01-18', { state: 'overdue', dueOn: '2027-01-15', daysLeft: -3 }],
    [
      'al día con un pago',
      '2027-01-15',
      [paid('2027-01-16', '2027-02-16')],
      '2027-01-20',
      { state: 'active', dueOn: '2027-02-15', daysLeft: 26 },
    ],
    [
      'en prueba con el primer mes ya pagado: vence al final del mes pagado',
      '2027-01-15',
      [paid('2027-01-16', '2027-02-16')],
      '2027-01-10',
      { state: 'trial', dueOn: '2027-02-15', daysLeft: 36 },
    ],
    [
      'dos pagos seguidos',
      null,
      [paid('2027-01-10', '2027-02-10'), paid('2027-02-10', '2027-03-10')],
      '2027-01-20',
      { state: 'active', dueOn: '2027-03-09', daysLeft: 48 },
    ],
    [
      'hueco por un pago anulado: vencido aunque haya un mes pagado más adelante',
      '2027-01-15',
      [paid('2027-02-16', '2027-03-16')],
      '2027-01-20',
      { state: 'overdue', dueOn: '2027-01-15', daysLeft: -5 },
    ],
    [
      'vence el día anterior al fin del período (period_to no se incluye)',
      null,
      [paid('2027-01-10', '2027-02-10')],
      '2027-02-10',
      { state: 'overdue', dueOn: '2027-02-09', daysLeft: -1 },
    ],
  ])('%s', (_, trialEndsOn, payments, today, expected) => {
    expect(billingStatus(trialEndsOn, payments, today)).toEqual(expected);
  });
});
