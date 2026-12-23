import {
  ACCOUNT_EVENTS,
  type ConfirmError,
  CONTACT_EVENTS,
  type Device,
  DEVICES,
  FUNNEL_STEPS,
  type FunnelStep,
  type VisitEventName,
} from './events';

export interface VisitLogEvent {
  name: VisitEventName;
  detail: ConfirmError | null;
}
/** Los eventos de una visita, en orden. */
export type VisitLog = VisitLogEvent[];

export interface StepCount {
  step: FunnelStep;
  visits: number;
}

const PATHS_SHOWN = 10;

/**
 * Cuántas visitas llegaron a cada paso "o más allá", a partir del último paso de cada una (1 = el primero).
 * Si se pierde un evento (o llega a confirmar desde un link compartido), contando pasos sueltos podría haber más gente
 * en un paso que en el anterior.
 */
export function countSteps(reached: { step: number; visits: number }[]): StepCount[] {
  return FUNNEL_STEPS.map((step, i) => ({
    step,
    visits: reached.reduce((sum, r) => (Math.max(r.step, 1) > i ? sum + r.visits : sum), 0),
  }));
}

/** El paso en el que se quedó más gente (en un empate, el primero). `null` si nadie se fue. */
export function biggestLoss(steps: StepCount[]): { step: FunnelStep; lost: number } | null {
  return steps.slice(0, -1).reduce<{ step: FunnelStep; lost: number } | null>((worst, { step, visits }, i) => {
    const lost = visits - steps[i + 1].visits;
    return lost > (worst?.lost ?? 0) ? { step, lost } : worst;
  }, null);
}

export interface DeviceCount {
  device: Device;
  visits: number;
  /** Visitas que reservaron. */
  booked: number;
  /** Reservas medidas: una visita puede hacer más de una. */
  bookings: number;
}

/** Siempre los dos dispositivos, en el mismo orden, aunque uno no tenga visitas. */
export function countDevices(rows: DeviceCount[]): DeviceCount[] {
  return DEVICES.map(
    (device) => rows.find((r) => r.device === device) ?? { device, visits: 0, booked: 0, bookings: 0 },
  );
}

const isAccountEvent = (name: VisitEventName) => (ACCOUNT_EVENTS as readonly string[]).includes(name);

const booked = (visit: VisitLog) => visit.some((e) => e.name === 'booked');
const lastStep = (visit: VisitLog) =>
  Math.max(...visit.map((e) => (FUNNEL_STEPS as readonly string[]).indexOf(e.name) + 1));

/** Visitas en las que pasó algo (una vez por visita) y cuántas de ellas terminaron sin reservar. */
function tally<K extends string>(visits: VisitLog[], keyOf: (e: VisitLogEvent) => K | null) {
  const counts = new Map<K, { visits: number; lost: number }>();
  for (const visit of visits) {
    for (const key of new Set(visit.map(keyOf))) {
      if (key === null) continue;
      const c = counts.get(key) ?? { visits: 0, lost: 0 };
      counts.set(key, { visits: c.visits + 1, lost: c.lost + (booked(visit) ? 0 : 1) });
    }
  }
  return [...counts].map(([name, c]) => ({ name, ...c })).sort((a, b) => b.visits - a.visits);
}

/**
 * Los recorridos más repetidos. Lo mismo hecho varias veces seguidas es un solo tramo ("cambió de día, varias veces"):
 * si cada cantidad fuera un recorrido distinto, casi ninguno se repetiría.
 */
function topPaths(visits: VisitLog[]) {
  const paths = new Map<string, { steps: (VisitLogEvent & { repeated: boolean })[]; visits: number }>();
  for (const visit of visits) {
    const steps: (VisitLogEvent & { repeated: boolean })[] = [];
    // Lo de la cuenta pasa después de reservar: es otra medición y separaría recorridos iguales hasta la reserva.
    for (const { name, detail } of visit.filter((e) => !isAccountEvent(e.name))) {
      const last = steps.at(-1);
      if (last?.name === name && last.detail === detail) last.repeated = true;
      else steps.push({ name, detail, repeated: false });
    }
    const key = JSON.stringify(steps);
    const path = paths.get(key) ?? { steps, visits: 0 };
    path.visits++;
    paths.set(key, path);
  }
  return [...paths.values()].sort((a, b) => b.visits - a.visits).slice(0, PATHS_SHOWN);
}

export function computeFunnel(visits: VisitLog[]) {
  const steps = countSteps(visits.map((v) => ({ step: lastStep(v), visits: 1 })));
  return {
    visits: visits.length,
    steps,
    biggestLoss: biggestLoss(steps),
    reasons: tally(visits, (e) => (e.name === 'no_slots' ? e.name : e.detail)),
    contacts: tally(visits, (e) => CONTACT_EVENTS.find((c) => c === e.name) ?? null),
    paths: { booked: topPaths(visits.filter(booked)), left: topPaths(visits.filter((v) => !booked(v))) },
    /** Reservas medidas (una visita puede hacer más de una), para comparar con las reales. */
    measuredBookings: visits.flat().filter((e) => e.name === 'booked').length,
  };
}
