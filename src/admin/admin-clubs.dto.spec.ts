import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ClubDataDto } from './admin-clubs.dto';

const slugErrors = (slug: string) =>
  validateSync(plainToInstance(ClubDataDto, { slug }))
    .filter((e) => e.property === 'slug')
    .flatMap((e) => Object.values(e.constraints ?? {}));

describe('link del club', () => {
  it.each(['cuenta', 'mis-turnos', 'login'])('no deja usar "%s", que es una pantalla de la web', (slug) => {
    expect(slugErrors(slug)).toContain('Ese link está reservado. Elegí otro.');
  });

  it('acepta uno que solo empieza igual', () => {
    expect(slugErrors('cuenta-regresiva')).toEqual([]);
  });
});
