/** Cuántas visitas buscaron un turno en un día de la semana (y una hora, salvo en los días llenos). */
export interface DemandCellRow {
  clubId: string;
  kind: 'full' | 'taken' | 'wanted';
  wantedDay: number;
  wantedHour: number | null;
  visits: number;
}

export interface DemandCell {
  dayOfWeek: number;
  hour: number | null;
  visits: number;
}

/** Cuántas filas de cada lista muestra el admin. */
export const TOP_CELLS = 5;

/**
 * Las celdas de un club y de un tipo, de más a menos visitas. A igual cantidad, por día y hora, para que el orden no
 * cambie entre una carga y otra.
 */
export function topCells(
  rows: DemandCellRow[],
  clubId: string,
  kind: DemandCellRow['kind'],
  count = TOP_CELLS,
): DemandCell[] {
  return rows
    .filter((r) => r.clubId === clubId && r.kind === kind)
    .map((r) => ({ dayOfWeek: r.wantedDay, hour: r.wantedHour, visits: r.visits }))
    .sort((a, b) => b.visits - a.visits || a.dayOfWeek - b.dayOfWeek || (a.hour ?? -1) - (b.hour ?? -1))
    .slice(0, count);
}
