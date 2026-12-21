import type { ConfirmError, VisitEventName } from './events';

/**
 * El turno que buscaba una visita: día de la semana (0 = domingo) y hora local (0–23). Nunca la fecha.
 * Un horario elegido en una visita que terminó reservando se borra (ver VisitEventsService.forgetBooked): con el día de
 * la visita, el día y la hora alcanzan para dar con esa reserva y unir el recorrido con un nombre y un celular.
 */
export interface WantedSlot {
  wantedDay: number | null;
  wantedHour: number | null;
}

const NONE: WantedSlot = { wantedDay: null, wantedHour: null };

/**
 * Qué se guarda del turno buscado, según el evento. Lo demás se descarta: la ruta es pública y un evento cualquiera no
 * tiene por qué traer un horario.
 * - `no_slots`: el día que estaba lleno (no hay hora: no había ninguna libre).
 * - `slot_selected` y `confirm_error` por `slot_taken`: día y hora del turno.
 */
export function wantedOf(e: {
  name: VisitEventName;
  detail?: ConfirmError;
  wantedDay?: number | null;
  wantedHour?: number | null;
}): WantedSlot {
  // `?? null`: la ruta acepta null explícito (IsOptional) y se trata igual que no mandarlo.
  const day = e.wantedDay ?? null;
  const hour = e.wantedHour ?? null;
  if (e.name === 'no_slots') return { wantedDay: day, wantedHour: null };
  const withHour = e.name === 'slot_selected' || (e.name === 'confirm_error' && e.detail === 'slot_taken');
  // Día y hora van juntos: una hora sin día (o al revés) no sirve para la demanda por franja.
  if (!withHour || day === null || hour === null) return NONE;
  return { wantedDay: day, wantedHour: hour };
}
