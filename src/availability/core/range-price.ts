/**
 * Precio de un turno de cualquier largo: se parte en tramos del largo del turno de la cancha, desde su inicio, y cada
 * tramo paga la franja donde empieza. Un tramo incompleto paga la parte proporcional (90 min en una cancha de 60 = 1,5
 * turnos). Así un turno de 120 min cuesta dos turnos, y uno que cruza de franja paga cada parte a su precio.
 * null si algún tramo cae fuera de horario. Pesos enteros.
 */
export function rangePrice(
  startsAt: Date,
  endsAt: Date,
  slotMinutes: number,
  priceAt: (instant: Date) => number | null,
): number | null {
  const slotMs = slotMinutes * 60_000;
  let total = 0;
  for (let t = startsAt.getTime(); t < endsAt.getTime(); t += slotMs) {
    const price = priceAt(new Date(t));
    if (price === null) return null;
    total += (price * Math.min(slotMs, endsAt.getTime() - t)) / slotMs;
  }
  return Math.round(total);
}
