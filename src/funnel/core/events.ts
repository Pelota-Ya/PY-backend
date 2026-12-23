/**
 * Los pasos hasta reservar, en orden. El orden define el embudo. Desde 2026-12-22 el link del club ya muestra los
 * horarios: `club_view` es también "vio los horarios".
 */
export const FUNNEL_STEPS = [
  'club_view',
  'slot_selected',
  'confirm_view',
  'confirm_tapped',
  'booked',
] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

/**
 * Día (local del club) desde el que el link del club muestra los horarios. Antes, `club_view` era solo el perfil:
 * quien lo abría y se iba no había visto los horarios (eso lo decía `times_view`).
 */
export const SINGLE_SCREEN_SINCE = '2026-12-22';

export const CONTACT_EVENTS = ['call_tapped', 'whatsapp_tapped', 'directions_tapped'] as const;

/** La oferta de cuenta que aparece con el turno listo, en orden: la vio, tocó "Guardar mis datos", volvió con la cuenta. */
export const ACCOUNT_EVENTS = ['account_offer_view', 'account_offer_tapped', 'account_ready'] as const;
export type AccountEvent = (typeof ACCOUNT_EVENTS)[number];

/** Lista cerrada: la ruta es pública y no acepta otra cosa. */
export const VISIT_EVENTS = [
  ...FUNNEL_STEPS,
  ...CONTACT_EVENTS,
  ...ACCOUNT_EVENTS,
  'sport_changed',
  'day_changed',
  'court_selected',
  'went_back',
  'no_slots',
  'confirm_error',
  // Paso viejo ("entró a los horarios", cuando eran otra pantalla). La web ya no lo manda; se acepta para no perder el
  // envío de una pestaña que quedó abierta con la versión anterior, y aparece en los recorridos de visitas viejas.
  'times_view',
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
