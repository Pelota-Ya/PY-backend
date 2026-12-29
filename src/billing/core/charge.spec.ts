import { calculateCharge, type PastFee } from './charge';
import { clubFee } from './fee';

const at = (local: string) => new Date(`${local}:00-03:00`);
const court = (topPrice: number) => ({ name: 'Cancha', sportCode: 'padel', topPrice });
const three = clubFee([court(40000), court(40000), court(30000)]); // $76.000
const two = clubFee([court(40000), court(40000)]); // $64.000
const typo = clubFee([court(400000), court(40000)]); // un cero de más
const none = clubFee([]);
const until = (fee: PastFee['fee'], local: string): PastFee => ({ fee, until: at(local) });
// Se cobra el mes que arranca el 01/02: manda lo que rigió en enero.
const january = { from: at('2027-01-01T00:00'), to: at('2027-02-01T00:00') };
const february = { from: january.to, to: at('2027-03-01T00:00') };

describe('calculateCharge', () => {
  it.each<[string, PastFee[], PastFee['fee'], typeof january, number]>([
    ['sin cambios se cobra la cuota de hoy', [], three, january, 76000],
    ['borra una cancha el 29: ese cobro no baja', [until(three, '2027-01-29T18:00')], two, january, 76000],
    ['…y el del mes siguiente sí', [until(three, '2027-01-29T18:00')], two, february, 64000],
    ['agrega una cancha: el próximo cobro ya sube', [until(two, '2027-01-29T18:00')], three, january, 76000],
    ['baja después de vencer: se cobra lo que rigió', [until(three, '2027-02-03T10:00')], two, january, 76000],
    ['sube después de vencer: cuenta para el siguiente', [until(two, '2027-02-03T10:00')], three, january, 64000],
    [
      'un cero de más corregido en el día no se cobra',
      [until(two, '2027-01-10T10:00'), until(typo, '2027-01-11T09:59')],
      two,
      january,
      64000,
    ],
    [
      'un cero de más que quedó un día entero sí (se ajusta a mano)',
      [until(two, '2027-01-10T10:00'), until(typo, '2027-01-11T10:00')],
      two,
      january,
      424000,
    ],
    [
      'dos cambios seguidos no esconden una cuota que se sostuvo más de un día',
      [until(two, '2027-01-10T10:00'), until(three, '2027-01-11T06:00'), until(typo, '2027-01-12T02:00')],
      two,
      january,
      76000,
    ],
    [
      'bajar el precio un rato cada día no esconde la cuota alta',
      [
        until(two, '2027-01-10T10:00'),
        until(three, '2027-01-11T06:00'),
        until(two, '2027-01-11T06:10'),
        until(three, '2027-01-12T02:00'),
      ],
      two,
      january,
      76000,
    ],
    ['cargó sus canchas después de vencer: no se cobra cero', [until(none, '2027-02-03T10:00')], two, january, 64000],
    [
      'el historial puede venir desordenado',
      [until(three, '2027-01-29T18:00'), until(two, '2027-01-05T10:00')],
      two,
      january,
      76000,
    ],
  ])('%s', (_, history, current, window, expected) => {
    expect(calculateCharge(history, current, window).calculated).toBe(expected);
  });

  it('dice de qué cuota anterior sale; si es la de hoy, null', () => {
    const past = until(three, '2027-01-29T18:00');
    expect(calculateCharge([past], two, january).peak).toBe(past);
    expect(calculateCharge([past], three, january).peak).toBeNull();
  });
});
