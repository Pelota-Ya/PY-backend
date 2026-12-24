/** Meses que muestra el admin, el actual incluido: medio año. */
export const REVENUE_MONTHS = 6;

/** Plata de los turnos jugados de un club en un mes. */
export interface MonthRevenue {
  /** YYYY-MM, en la zona del club. */
  month: string;
  /** Suma del precio de los turnos jugados (pesos). */
  income: number;
  /** La parte que entró por el link (reservas web, sin los turnos fijos). */
  webIncome: number;
  bookings: number;
  /** Turnos jugados sin precio cargado (por ejemplo, uno a mano sin precio): no suman a `income`. */
  unpriced: number;
}

/** "2026-12" → "2026-11". */
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Los últimos `count` meses (YYYY-MM), del más viejo al actual. `today` = fecha local YYYY-MM-DD. */
export function lastMonths(today: string, count = REVENUE_MONTHS): string[] {
  const months = [today.slice(0, 7)];
  while (months.length < count) months.unshift(previousMonth(months[0]));
  return months;
}

/** Todos los meses pedidos, en orden: los que no tienen fila salen en cero (un gráfico con huecos miente). */
export function fillMonths(rows: MonthRevenue[], months: string[]): MonthRevenue[] {
  return months.map(
    (month) => rows.find((r) => r.month === month) ?? { month, income: 0, webIncome: 0, bookings: 0, unpriced: 0 },
  );
}

/**
 * Cuánto es la cuota de Pelota Ya (con los precios de hoy) sobre lo que cobró el club el último mes completo (el actual está en curso y
 * siempre parecería caro). null sin cuota (no tiene canchas con precio) o si ese mes no cobró nada.
 */
export function planShare(months: MonthRevenue[], planPrice: number | null): number | null {
  const lastFull = months.at(-2);
  if (!planPrice || !lastFull?.income) return null;
  return planPrice / lastFull.income;
}
