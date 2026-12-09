import { Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity('event_conflicts')
@Unique('uq_event_conflicts_key_hash', ['idemKey', 'payloadHash'])
export class EventConflictEntity {
  @PrimaryGeneratedColumn('increment', { type: 'bigint' })
  id: string;

  @Column({ name: 'idem_key', type: 'text' })
  idemKey: string;

  @Column({ type: 'jsonb' })
  raw: object;

  @Column({ name: 'payload_hash', type: 'text' })
  payloadHash: string;

  @Column({
    name: 'received_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  receivedAt: Date;
}
