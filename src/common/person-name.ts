/** Nombre de una persona (jugador, cliente, dueño): letras con tildes y ñ, espacios, apóstrofo, punto y guion. */
export const PERSON_NAME = /^\p{L}[\p{L}\p{M} '’.-]*$/u;
export const PERSON_NAME_MESSAGE = 'Empezá con una letra. Solo letras, espacios, apóstrofo, punto o guion.';
