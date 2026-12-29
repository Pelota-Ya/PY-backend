import { Repository } from 'typeorm';
import { AvailabilityService } from '@/availability/availability.service';
import { Club } from '@/clubs/club.entity';
import { Court } from '@/courts/court.entity';
import { ClubDirectoryService, DIRECTORY_TTL_MS } from '../club-directory.service';

const NOW = new Date('2026-12-08T19:30:00-03:00');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const SLUGS = ['uno', 'dos', 'tres', 'cuatro'];

/** Cuatro clubes con un horario libre hoy: un cálculo completo son cuatro lecturas de disponibilidad. */
function setup() {
  const clubs = SLUGS.map((slug) => ({ id: slug, slug, name: slug, timezone: 'UTC', bookingWindowDays: 14 }));
  const courts = SLUGS.map((clubId) => ({ clubId, sport: { code: 'padel', name: 'Pádel' } }));
  const findClubs = jest.fn(() => Promise.resolve(clubs));
  const calendarDay = jest.fn(() =>
    Promise.resolve([{ court: { sportCode: 'padel' }, slots: [{ startsAt: later(3600_000), available: true }] }]),
  );
  const svc = new ClubDirectoryService(
    { today: () => '2026-12-08', calendarDay } as unknown as AvailabilityService,
    { find: findClubs } as unknown as Repository<Club>,
    { find: () => Promise.resolve(courts) } as unknown as Repository<Court>,
  );
  return { svc, findClubs, calendarDay };
}

describe('caché del directorio de clubes', () => {
  it('diez visitas seguidas hacen una sola lectura de disponibilidad por club', async () => {
    const { svc, findClubs, calendarDay } = setup();
    for (let i = 0; i < 10; i++) expect(await svc.list()).toHaveLength(SLUGS.length);
    expect(findClubs).toHaveBeenCalledTimes(1);
    expect(calendarDay).toHaveBeenCalledTimes(SLUGS.length);
  });

  it('mezcla el orden en cada respuesta, aunque salga de la caché', async () => {
    const { svc, findClubs } = setup();
    const slugs = async (random: () => number) => (await svc.list(NOW, random)).map((c) => c.slug);
    expect(await slugs(() => 0)).toEqual(['dos', 'tres', 'cuatro', 'uno']);
    expect(await slugs(() => 0.99)).toEqual(SLUGS);
    expect(findClubs).toHaveBeenCalledTimes(1);
  });

  it('vuelve a calcular recién cuando vence', async () => {
    const { svc, findClubs } = setup();
    await svc.list(NOW);
    await svc.list(later(DIRECTORY_TTL_MS - 1));
    expect(findClubs).toHaveBeenCalledTimes(1);
    await svc.list(later(DIRECTORY_TTL_MS));
    expect(findClubs).toHaveBeenCalledTimes(2);
  });

  it('las visitas juntas con la caché vencida comparten un solo cálculo', async () => {
    const { svc, findClubs } = setup();
    await svc.list(NOW);
    await Promise.all(Array.from({ length: 10 }, () => svc.list(later(DIRECTORY_TTL_MS))));
    expect(findClubs).toHaveBeenCalledTimes(2);
  });

  it('si el cálculo falla, el error no se guarda', async () => {
    const { svc, findClubs } = setup();
    findClubs.mockRejectedValueOnce(new Error('base caída'));
    const together = await Promise.allSettled([svc.list(NOW), svc.list(NOW)]);
    expect(together.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(findClubs).toHaveBeenCalledTimes(1);
    expect(await svc.list(NOW)).toHaveLength(SLUGS.length);
  });
});
