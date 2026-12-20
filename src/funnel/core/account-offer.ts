import { addLocalDays } from '@/availability/core/local-time';

/** Semanas que muestra el admin, la actual incluida. Las visitas se borran a los 90 días: no hay más de 12. */
export const ACCOUNT_OFFER_WEEKS = 8;

/** Visitas (no toques) por semana: una persona que vuelve a ver la oferta en la misma visita cuenta una vez. */
export interface AccountOfferWeek {
  /** Lunes de la semana, YYYY-MM-DD. */
  week: string;
  /** Vieron la oferta. */
  views: number;
  /** Tocaron "Guardar mis datos". */
  tapped: number;
  /** Volvieron con la cuenta lista: crearon una o entraron a la que ya tenían. */
  ready: number;
}

/** Lunes de la semana de una fecha YYYY-MM-DD. */
export function mondayOf(date: string): string {
  const sunday0 = new Date(`${date}T12:00:00Z`).getUTCDay();
  return addLocalDays(date, -((sunday0 + 6) % 7));
}

/** Las últimas `count` semanas, de la más vieja a la actual, con cero en las que no tuvieron visitas. */
export function fillWeeks(rows: AccountOfferWeek[], today: string, count = ACCOUNT_OFFER_WEEKS): AccountOfferWeek[] {
  const current = mondayOf(today);
  return Array.from({ length: count }, (_, i) => {
    const week = addLocalDays(current, (i - count + 1) * 7);
    return rows.find((r) => r.week === week) ?? { week, views: 0, tapped: 0, ready: 0 };
  });
}
