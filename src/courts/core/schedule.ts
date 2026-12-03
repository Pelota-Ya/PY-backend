/**
 * Horarios y precios de una cancha como los dicta un club ("lunes a viernes de 18 a 1, $38.000"), contra las
 * franjas por día que guarda la base (price_rules). Funciones puras.
 */
export interface ScheduleRule {
  /** 0 = domingo … 6 = sábado. */
  dayOfWeek: number;
  startMinute: number;
  /** <= startMinute = cruza la medianoche. 1440 = hasta las 00:00. */
  endMinute: number;
  price: number;
}

export interface ScheduleBlock extends Omit<ScheduleRule, 'dayOfWeek'> {
  days: number[];
}

const DAY = 1440;
const WEEK = 7 * DAY;

export const ruleMinutes = (r: Pick<ScheduleRule, 'startMinute' | 'endMinute'>) =>
  r.endMinute > r.startMinute ? r.endMinute - r.startMinute : r.endMinute + DAY - r.startMinute;

export function expandSchedule(blocks: ScheduleBlock[]): ScheduleRule[] {
  return blocks.flatMap(({ days, ...rest }) => [...new Set(days)].map((dayOfWeek) => ({ dayOfWeek, ...rest })));
}

/** Junta los días que comparten horario y precio. */
export function groupSchedule(rules: ScheduleRule[]): ScheduleBlock[] {
  const groups = new Map<string, ScheduleBlock>();
  for (const { dayOfWeek, startMinute, endMinute, price } of rules) {
    const key = `${startMinute}-${endMinute}-${price}`;
    const block = groups.get(key) ?? { days: [], startMinute, endMinute, price };
    block.days.push(dayOfWeek);
    groups.set(key, block);
  }
  const blocks = [...groups.values()];
  for (const b of blocks) b.days.sort((x, y) => x - y);
  return blocks.sort((x, y) => x.startMinute - y.startMinute || x.days[0] - y.days[0]);
}

/** El primer día con dos franjas que se pisan (también de madrugada y entre sábado y domingo), o null. */
export function overlappingDay(rules: ScheduleRule[]): number | null {
  const week = rules
    .map((r) => ({ day: r.dayOfWeek, start: r.dayOfWeek * DAY + r.startMinute, length: ruleMinutes(r) }))
    .sort((a, b) => a.start - b.start);
  for (let i = 0; i < week.length; i++) {
    const next = week[(i + 1) % week.length];
    const gap = i + 1 < week.length ? next.start - week[i].start : next.start + WEEK - week[i].start;
    if (week.length > 1 && gap < week[i].length) return next.day;
  }
  return null;
}
