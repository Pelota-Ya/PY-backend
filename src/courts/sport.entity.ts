import { Column, Entity, PrimaryColumn } from 'typeorm';

/** Catálogo fijo (se carga en la migración inicial). El deporte va por cancha, no por club. */
@Entity('sports')
export class Sport {
  @PrimaryColumn()
  code!: string;

  @Column()
  name!: string;
}
