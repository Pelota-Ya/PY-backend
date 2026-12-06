import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, Repository } from 'typeorm';
import { ApiError } from '@/common/api-error';
import { normalizeArPhone } from '@/common/phone';
import { Customer } from './customer.entity';

/** `code` y `message` distintos cuando un formulario tiene más de un teléfono (club y dueño en el admin). */
export function normalizeOrFail(
  rawPhone: string,
  code = 'BAD_PHONE',
  message = 'Revisá el celular: tiene que ser un número argentino válido.',
): string {
  const phoneE164 = normalizeArPhone(rawPhone);
  if (!phoneE164) throw new ApiError(HttpStatus.BAD_REQUEST, code, message);
  return phoneE164;
}

@Injectable()
export class CustomersService {
  constructor(@InjectRepository(Customer) private readonly customers: Repository<Customer>) {}

  /**
   * Busca o crea el jugador por teléfono (identidad por club).
   * - `overwriteName: true` solo desde el panel (el encargado conoce al cliente).
   * - Desde la web pública NUNCA se pisa el nombre: cualquiera podría escribir el teléfono de otro.
   */
  async upsertByPhone(
    clubId: string,
    name: string,
    rawPhone: string,
    opts: { overwriteName: boolean },
    /** Para que corra en la transacción de quien llama (si después falla, no queda el nombre pisado). */
    em?: EntityManager,
  ): Promise<Customer> {
    const phoneE164 = normalizeOrFail(rawPhone);
    const repo = em ? em.getRepository(Customer) : this.customers;
    const insert = repo.createQueryBuilder().insert().values({ clubId, name: name.trim(), phoneE164 });
    if (opts.overwriteName) insert.orUpdate(['name', 'updated_at'], ['club_id', 'phone_e164']);
    else insert.orIgnore();
    await insert.execute();
    return repo.findOneByOrFail({ clubId, phoneE164 });
  }
}
