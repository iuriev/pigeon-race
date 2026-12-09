import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EventConflictEntity } from '../db/event-conflict.entity.js';
import { EventEntity } from '../db/event.entity.js';
import {
  canonicalJson,
  idempotencyKey,
  type NormalizedEvent,
} from '../protocol/normalize.js';

export type IngestStatus = 'accepted' | 'duplicate' | 'conflict_ignored';

@Injectable()
export class EventStore {
  private readonly logger = new Logger(EventStore.name);

  constructor(private readonly dataSource: DataSource) {}

  async ingest(
    event: NormalizedEvent,
    raw: unknown,
  ): Promise<{ status: IngestStatus }> {
    const idemKey = idempotencyKey(event);
    const result = await this.dataSource
      .createQueryBuilder()
      .insert()
      .into(EventEntity)
      .values({
        type: event.type,
        idemKey,
        payload: event,
        raw: raw as object,
        raceId: 'raceId' in event ? event.raceId : null,
        timerId: 'timerId' in event ? event.timerId : null,
        ring: event.type === 'arrival' ? event.ring : null,
      })
      .orIgnore()
      .returning(['id'])
      .execute();

    if (Array.isArray(result.raw) && result.raw.length > 0) {
      return { status: 'accepted' };
    }

    const existing = await this.dataSource
      .getRepository(EventEntity)
      .findOneByOrFail({ idemKey });
    if (canonicalJson(existing.payload) === canonicalJson(event)) {
      return { status: 'duplicate' };
    }

    const payloadHash = createHash('sha256')
      .update(canonicalJson(event))
      .digest('hex');
    await this.dataSource
      .createQueryBuilder()
      .insert()
      .into(EventConflictEntity)
      .values({ idemKey, payloadHash, raw: raw as object })
      .orIgnore()
      .execute();
    this.logger.warn(
      `conflicting event for key ${idemKey}: keeping first version`,
    );
    return { status: 'conflict_ignored' };
  }
}
