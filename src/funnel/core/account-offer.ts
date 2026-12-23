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

export const NO_OFFER = { views: 0, tapped: 0, ready: 0 };
