import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ApiError, notFound } from '@/common/api-error';
import { Club } from './club.entity';

const SLUG_RE = /^[a-z0-9-]{3,60}$/;

export interface WebBookingSettings {
  maxActiveNew: number;
  maxActiveKnown: number;
  requireApprovalForNew: boolean;
  burstThreshold: number;
  burstWindowMinutes: number;
  playersChooseCourt: boolean;
}

/** Lo que manda el panel: un panel viejo todavía no manda `playersChooseCourt` (queda como está). */
export type WebBookingSettingsInput = Omit<WebBookingSettings, 'playersChooseCourt'> & { playersChooseCourt?: boolean };

export const webBookingSettingsOf = (c: Club): WebBookingSettings => ({
  maxActiveNew: c.maxActiveBookingsNew,
  maxActiveKnown: c.maxActiveBookingsKnown,
  requireApprovalForNew: c.requireApprovalForNew,
  burstThreshold: c.burstThreshold,
  burstWindowMinutes: c.burstWindowMinutes,
  playersChooseCourt: c.playersChooseCourt,
});

@Injectable()
export class ClubsService {
  constructor(@InjectRepository(Club) private readonly clubs: Repository<Club>) {}

  /** Club visible al público. Un club suspendido o dado de baja no recibe reservas. */
  async findPublicBySlug(slug: string): Promise<Club> {
    if (!SLUG_RE.test(slug)) throw notFound('No encontramos ese club.');
    const club = await this.clubs.findOneBy({ slug });
    if (!club || club.lifecycle === 'lead' || club.lifecycle === 'churned') throw notFound('No encontramos ese club.');
    if (club.lifecycle === 'suspended') {
      throw new ApiError(
        HttpStatus.GONE,
        'CLUB_SUSPENDED',
        // Con el nombre: la web lo muestra tal cual en vez de "No encontramos ese club" (que parece un link roto).
        // Con el WhatsApp, el jugador tiene cómo reservar igual.
        club.phone
          ? `${club.name} no está tomando reservas online por ahora. Escribiles por WhatsApp para reservar.`
          : `${club.name} no está tomando reservas online por ahora.`,
        { phone: club.phone ?? null },
      );
    }
    return club;
  }

  /** Ajustes del freno al acaparamiento. Solo el dueño (lo controla el guard de la ruta). */
  async updateWebBookingSettings(id: string, s: WebBookingSettingsInput): Promise<WebBookingSettings> {
    if (s.maxActiveNew > s.maxActiveKnown) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'BAD_LIMITS',
        'El tope para números nuevos no puede ser mayor que el de clientes conocidos.',
      );
    }
    await this.clubs.update(
      { id },
      {
        maxActiveBookingsNew: s.maxActiveNew,
        maxActiveBookingsKnown: s.maxActiveKnown,
        requireApprovalForNew: s.requireApprovalForNew,
        burstThreshold: s.burstThreshold,
        burstWindowMinutes: s.burstWindowMinutes,
        playersChooseCourt: s.playersChooseCourt,
      },
    );
    return webBookingSettingsOf(await this.getById(id));
  }

  async getById(id: string): Promise<Club> {
    const club = await this.clubs.findOneBy({ id });
    if (!club) throw notFound('No encontramos ese club.');
    return club;
  }
}
