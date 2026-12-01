import { Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { Club } from '@/clubs/club.entity';

/** Jugador sin cuenta. Su identidad es el teléfono normalizado, por club. */
@Entity('customers')
@Unique(['clubId', 'phoneE164'])
export class Customer extends BaseEntity {
  @Column('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  @Column()
  name!: string;

  @Column({ name: 'phone_e164' })
  phoneE164!: string;
}
