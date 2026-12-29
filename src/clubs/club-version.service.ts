import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ClubMember } from './club-member.entity';

const QUARTER = 15 * 60_000;

/** "¿Cambió algo?" para el panel: un texto que solo sirve para comparar con el anterior. */
@Injectable()
export class ClubVersionService {
  constructor(private readonly ds: DataSource) {}

  async of(member: ClubMember, now = new Date()): Promise<string> {
    // `club_versions` la mantienen triggers (migración ClubVersions): cambia con cualquier dato del club.
    const [row] = await this.ds.query<{ version: string }[]>(`SELECT version FROM club_versions WHERE club_id = $1`, [
      member.clubId,
    ]);
    return [
      row?.version,
      // Lo que cambia solo por la hora (un turno que terminó y falta cobrar, un hueco que pasó). Casi todos los turnos
      // caen en cuartos de hora; en una cancha que abre 18:10, o en una alerta que vence, se ve hasta 15 min después.
      Math.floor(now.getTime() / QUARTER),
      // La campana es de cada persona: si la vio o la vació en otro dispositivo, acá también cambia.
      member.notificationsSeenAt?.getTime(),
      member.notificationsClearedAt?.getTime(),
    ].join('.');
  }
}
