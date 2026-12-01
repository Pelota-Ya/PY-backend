import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ApiError, notFound } from '@/common/api-error';
import { Club } from './club.entity';

const SLUG_RE = /^[a-z0-9-]{3,60}$/;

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
        'Este club no está tomando reservas online por ahora. Escribiles directo.',
      );
    }
    return club;
  }

  async getById(id: string): Promise<Club> {
    const club = await this.clubs.findOneBy({ id });
    if (!club) throw notFound('No encontramos ese club.');
    return club;
  }
}
