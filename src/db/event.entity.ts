import { Column, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type { NormalizedEvent } from '../protocol/normalize.js';

@Entity('events')
@Unique('uq_events_idem_key', ['idemKey'])
export class EventEntity {
  @PrimaryGeneratedColumn('increment', { type: 'bigint' })
  id: string;

  @Index('idx_events_type')
  @Column({ type: 'text' })
  type: string;

  @Column({ name: 'idem_key', type: 'text' })
  idemKey: string;

  @Column({ type: 'jsonb' })
  payload: NormalizedEvent;

  @Column({ type: 'jsonb' })
  raw: object;

  @Index('idx_events_race_id')
  @Column({ name: 'race_id', type: 'text', nullable: true })
  raceId: string | null;

  @Index('idx_events_timer_id')
  @Column({ name: 'timer_id', type: 'text', nullable: true })
  timerId: string | null;

  @Column({ type: 'text', nullable: true })
  ring: string | null;

  @Column({
    name: 'received_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  receivedAt: Date;
}
