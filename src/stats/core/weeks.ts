import { addLocalDays } from '@/availability/core/local-time';

/** Para decidir cuál es la semana actual en lo que ve el equipo. Cada dato se ubica con la zona de su club. */
export const TEAM_TIMEZONE = 'America/Argentina/Buenos_Aires';

/** Lunes de la semana de una fecha YYYY-MM-DD. La semana va de lunes a domingo. */
export function mondayOf(date: string): string {
  const sunday0 = new Date(`${date}T12:00:00Z`).getUTCDay();
  return addLocalDays(date, -((sunday0 + 6) % 7));
}

/** El lunes de la semana más vieja de las últimas `count`, la actual incluida. */
export const firstWeekOf = (today: string, count: number) => addLocalDays(mondayOf(today), -(count - 1) * 7);

/**
 * Las últimas `count` semanas, de la más vieja a la actual. Las que no tienen fila salen con `empty`: un gráfico que
 * saltea semanas vacías miente sobre la tendencia.
 */
export function fillWeeks<T extends { week: string }>(
  rows: T[],
  today: string,
  count: number,
  empty: Omit<T, 'week'>,
): T[] {
  const first = firstWeekOf(today, count);
  return Array.from({ length: count }, (_, i) => {
    const week = addLocalDays(first, i * 7);
    // plural-ok: es un spread, no un texto
    return rows.find((r) => r.week === week) ?? ({ ...empty, week } as T);
  });
}
