import { Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { ClubMember } from '@/clubs/club-member.entity';
import { BaseEntity } from '@/common/base.entity';

/** Una notificación que esta persona quitó de su campana. La reserva no cambia. */
@Entity('notification_dismissals')
@Unique(['memberId', 'key'])
export class NotificationDismissal extends BaseEntity {
  @Column('uuid')
  memberId!: string;

  @ManyToOne(() => ClubMember, { onDelete: 'CASCADE' })
  @JoinColumn()
  member!: ClubMember;

  @Column({ type: 'varchar' })
  key!: string;
}
