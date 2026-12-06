import { Transform } from 'class-transformer';

/** Saca espacios al principio y al final. Lo que no es texto pasa igual: lo rechaza el validador. */
export const Trim = () =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

/** Campo opcional: vacío o solo espacios cuenta como "sin cargar". */
export const TrimToUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : (value ?? undefined),
  );

/** Campo que se puede borrar al editar: vacío, solo espacios o null cuentan como "borrarlo" (null). Sin mandar sigue sin mandar. */
export const TrimToNull = () =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value));
