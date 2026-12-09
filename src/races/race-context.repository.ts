import { Injectable } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { EventEntity } from '../db/event.entity.js';
import type { RaceInput } from '../domain/race-report.js';
import type { NormalizedEvent } from '../protocol/normalize.js';
import { toRaceInput } from './event-mapper.js';

const TIMER_TYPES = ['arrival', 'power_on', 'clock_check'];

/**
 * Loads the domain input for one race from the raw event store (ADR-0002: computed on read, no
 * derived tables). Every timer event of every timer is loaded, not only timers with arrivals in this
 * race: loft inference (spec §6.2) depends on other timers' lofts, so a filtered load could change
 * the result.
 */
@Injectable()
export class RaceContextRepository {
  constructor(private readonly dataSource: DataSource) {}

  private async payloads(types: string[]): Promise<NormalizedEvent[]> {
    const rows = await this.dataSource.getRepository(EventEntity).find({
      select: { id: true, payload: true },
      where: { type: In(types) },
      order: { id: 'ASC' },
    });
    return rows.map((r) => r.payload);
  }

  async load(raceId: string): Promise<RaceInput | null> {
    const exists = await this.dataSource
      .getRepository(EventEntity)
      .existsBy({ type: 'race', raceId });
    if (!exists) return null;
    const [races, timerEvents, replacements] = await Promise.all([
      this.payloads(['race']),
      this.payloads(TIMER_TYPES),
      this.payloads(['ring_replaced']),
    ]);
    return toRaceInput([...races, ...timerEvents, ...replacements], raceId);
  }

  /** All received races (for the UI and reviewers), sorted by raceId. */
  async listRaces(): Promise<{ raceId: string; releaseAt: number }[]> {
    const races = await this.payloads(['race']);
    return races
      .flatMap((e) =>
        e.type === 'race' ? [{ raceId: e.raceId, releaseAt: e.releaseAt }] : [],
      )
      .sort((a, b) => (a.raceId < b.raceId ? -1 : a.raceId > b.raceId ? 1 : 0));
  }
}
