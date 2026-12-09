import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('event_conflicts')
export class EventConflictEntity {
  @PrimaryGeneratedColumn('increment', { type: 'bigint' })
  id: string;

  @Column({ name: 'idem_key', type: 'text' })
  idemKey: string;

  @Column({ type: 'jsonb' })
  raw: object;

  @Column({
    name: 'received_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  receivedAt: Date;
}
