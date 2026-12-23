import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { Club } from '@/clubs/club.entity';
import { BaseEntity } from '@/common/base.entity';
import type { ImageKind } from './image-processor';

/** Una imagen del club: su logo, su banner o una foto del complejo. El archivo vive en el almacenamiento (StorageService). */
@Entity('club_images')
export class ClubImage extends BaseEntity {
  @Column('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  @Column({ type: 'varchar' })
  kind!: ImageKind;

  /** Clave del archivo (`img/<uuid>.webp`), nunca la URL: la arma StorageService.publicUrl. */
  @Column({ type: 'varchar', unique: true })
  storageKey!: string;

  @Column({ type: 'int' })
  width!: number;

  @Column({ type: 'int' })
  height!: number;

  /** Orden de las fotos del complejo (0 = primera). El logo y el banner quedan en 0. */
  @Column({ type: 'int', default: 0 })
  position!: number;
}
