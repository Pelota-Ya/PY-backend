/** Nombre de una persona (jugador, cliente, dueño): letras con tildes y ñ, espacios, apóstrofo, punto y guion. */
export const PERSON_NAME = /^\p{L}[\p{L}\p{M} '’.-]*$/u;
export const PERSON_NAME_MESSAGE = 'Empezá con una letra. Solo letras, espacios, apóstrofo, punto o guion.';

/** Tope de largo del nombre de un cliente: con su propio mensaje, para no confundirlo con "falta el nombre". */
export const PERSON_NAME_MAX = 60;
export const PERSON_NAME_TOO_LONG = `El nombre puede tener hasta ${PERSON_NAME_MAX} letras.`;
