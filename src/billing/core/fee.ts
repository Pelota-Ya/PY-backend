/** Qué parte de su turno más caro paga cada cancha, de la más cara a la más barata. De la 4ª en adelante, la última. */
const PERCENTS = [100, 60, 40, 20];
const ROUND_TO = 1000;

/** Una cancha activa. `topPrice` = el precio más alto de sus franjas, sin importar cuánto dura el turno; null sin horarios. */
export interface FeeCourt {
  name: string;
  sportCode: string;
  topPrice: number | null;
}

export interface ClubFee {
  /** Cuotas en pesos, redondeadas hacia abajo a $1.000. */
  monthly: number;
  semester: number;
  annual: number;
  /** Canchas activas, tengan o no horarios. */
  activeCourts: number;
  /** Las que pagan, de la más cara a la más barata. `amount` va sin redondear: se redondea la suma. */
  courts: { name: string; sportCode: string; topPrice: number; percent: number; amount: number }[];
}

const floor = (n: number) => Math.floor(n / ROUND_TO) * ROUND_TO;

/**
 * La cuota de un club con sus precios de hoy: el turno más caro de cada cancha activa, y cada cancha extra paga menos.
 * Semestral: 6 cuotas con 10% de descuento. Anual: 10 cuotas.
 */
export function clubFee(active: FeeCourt[]): ClubFee {
  const courts = active
    .flatMap(({ topPrice, ...c }) => (topPrice === null ? [] : [{ ...c, topPrice }]))
    .sort((a, b) => b.topPrice - a.topPrice)
    .map((c, i) => {
      const percent = PERCENTS[Math.min(i, PERCENTS.length - 1)];
      return { ...c, percent, amount: (c.topPrice * percent) / 100 };
    });
  // En enteros: sumar los importes ya divididos puede quedar un centavo abajo de los $1.000 y perder una cuota.
  const monthly = floor(courts.reduce((acc, c) => acc + c.topPrice * c.percent, 0) / 100);
  return {
    monthly,
    semester: floor((monthly * 54) / 10),
    annual: monthly * 10,
    activeCourts: active.length,
    courts,
  };
}
