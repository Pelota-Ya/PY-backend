import type { Club } from '@/clubs/club.entity';
import { chargeOf } from './club-charge';
import type { ClubFeeHistory } from './club-fee-history.entity';
import type { ClubPayment } from './club-payment.entity';
import { clubFee } from './core/fee';

const court = (topPrice: number) => ({ name: 'Cancha', sportCode: 'padel', topPrice });
const three = clubFee([court(40000), court(40000), court(30000)]); // $76.000
const two = clubFee([court(40000), court(40000)]); // $64.000
const club = { trialEndsOn: '2027-01-30', timezone: 'America/Argentina/Buenos_Aires' } as Club;
const removed = [{ fee: three, until: new Date('2027-01-29T18:00:00-03:00') }] as ClubFeeHistory[];
const paid = { periodFrom: '2027-01-31', periodTo: '2027-02-28', voidedAt: null } as ClubPayment;
const of = (payments: ClubPayment[], now: string) =>
  chargeOf(club, two, payments, removed, [], now, new Date(`${now}T12:00:00-03:00`));

describe('chargeOf', () => {
  it('a fin de mes, la misma baja no se cobra dos veces', () => {
    expect(of([], '2027-01-30')).toMatchObject({ periodFrom: '2027-01-31', amount: 76000 });
    expect(of([paid], '2027-02-10')).toMatchObject({ periodFrom: '2027-02-28', amount: 64000, peak: null });
  });

  it('vencido hace meses, cuenta el mes anterior al que debe y no el último', () => {
    expect(of([], '2027-06-15')).toMatchObject({ periodFrom: '2027-01-31', amount: 76000 });
  });
});
