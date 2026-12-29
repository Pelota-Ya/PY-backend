import type { EntityManager } from 'typeorm';
import { Club } from '@/clubs/club.entity';
import { ClubFeeHistory } from './club-fee-history.entity';
import { clubFee, type ClubFee, type FeeCourt } from './core/fee';

/** La cuota de cada club con los precios que tiene cargados hoy. Un club sin canchas activas no está en el mapa. */
export async function currentFees(em: EntityManager, clubId?: string): Promise<Map<string, ClubFee>> {
  const rows: (FeeCourt & { clubId: string })[] = await em.query(
    `SELECT c.club_id AS "clubId", c.name, c.sport_code AS "sportCode", max(r.price)::int AS "topPrice"
     FROM courts c LEFT JOIN price_rules r ON r.court_id = c.id
     WHERE c.active AND ($1::uuid IS NULL OR c.club_id = $1)
     GROUP BY c.id
     ORDER BY c.sort_order, c.name, c.id`,
    [clubId ?? null],
  );
  const byClub = new Map<string, FeeCourt[]>();
  for (const { clubId: id, ...court } of rows) byClub.set(id, [...(byClub.get(id) ?? []), court]);
  return new Map([...byClub].map(([id, courts]) => [id, clubFee(courts)]));
}

export const currentFee = async (em: EntityManager, clubId: string): Promise<ClubFee> =>
  (await currentFees(em, clubId)).get(clubId) ?? clubFee([]);

/**
 * La cuota antes de cambiar una cancha, con el club trabado: sin esto, dos cambios a la vez anotan el historial al revés
 * y se pierde la cuota alta. `for_no_key_update`: no choca con las reservas que entran. Va después del lock de la cancha.
 */
export async function lockFee(em: EntityManager, clubId: string): Promise<ClubFee> {
  await em.findOne(Club, { where: { id: clubId }, lock: { mode: 'for_no_key_update' } });
  return currentFee(em, clubId);
}

/**
 * Después de tocar canchas o precios, guarda la cuota que regía (`before`) si cambió. Todo lo que modifique una cancha
 * tiene que llamarla en la MISMA transacción y con el club trabado (`lockFee`): si no, esa baja no se ve al cobrar.
 */
export async function recordFeeChange(em: EntityManager, clubId: string, before: ClubFee) {
  if ((await currentFee(em, clubId)).monthly === before.monthly) return;
  await em.insert(ClubFeeHistory, { clubId, fee: before as never, until: new Date() });
}
