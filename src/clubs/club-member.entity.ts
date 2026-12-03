import { Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { BaseEntity } from '@/common/base.entity';
import { User } from '@/users/user.entity';
import { Club } from './club.entity';

export type ClubRole = 'owner' | 'staff';

@Entity('club_members')
@Unique(['userId', 'clubId'])
export class ClubMember extends BaseEntity {
  @Column('uuid')
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn()
  user!: User;

  @Column('uuid')
  clubId!: string;

  @ManyToOne(() => Club, { onDelete: 'CASCADE' })
  @JoinColumn()
  club!: Club;

  @Column({ type: 'varchar' })
  role!: ClubRole;

  /** Último uso del panel. Se actualiza como máximo cada 10 minutos (ClubAccessGuard). */
  @Column({ type: 'timestamptz', nullable: true })
  lastActiveAt!: Date | null;
}
