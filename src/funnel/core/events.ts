/** Los pasos hasta reservar, en orden. El orden define el embudo. */
export const FUNNEL_STEPS = [
  'club_view',
  'times_view',
  'slot_selected',
  'confirm_view',
  'confirm_tapped',
  'booked',
] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export const CONTACT_EVENTS = ['call_tapped', 'whatsapp_tapped', 'directions_tapped'] as const;

/** Lista cerrada: la ruta es pública y no acepta otra cosa. */
export const VISIT_EVENTS = [
  ...FUNNEL_STEPS,
  ...CONTACT_EVENTS,
  'sport_changed',
  'day_changed',
  'court_selected',
  'went_back',
  'no_slots',
  'confirm_error',
] as const;
export type VisitEventName = (typeof VISIT_EVENTS)[number];

/** Por qué no se pudo confirmar (`detail` de `confirm_error`). Nunca lo que escribió la persona. */
export const CONFIRM_ERRORS = [
  'bad_name',
  'bad_phone',
  'slot_taken',
  'court_changed',
  'too_many',
  'captcha',
  'network',
  'timeout',
  'other',
] as const;
export type ConfirmError = (typeof CONFIRM_ERRORS)[number];

export const DEVICES = ['mobile', 'desktop'] as const;
export type Device = (typeof DEVICES)[number];
