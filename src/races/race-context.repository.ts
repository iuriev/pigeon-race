import { Injectable } from '@nestjs/common';
import { DataSource, In, type EntityManager } from 'typeorm';
import { EventEntity } from '../db/event.entity.js';
import type { RaceInput } from '../domain/race-report.js';
import type { TimerEvent } from '../domain/types.js';
import type { NormalizedEvent } from '../protocol/normalize.js';
import { toRaceInput, toTimerEvents } from './event-mapper.js';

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

  private async payloads(
    em: EntityManager,
    types: string[],
    timerId?: string,
  ): Promise<NormalizedEvent[]> {
    const rows = await em.getRepository(EventEntity).find({
      select: { id: true, payload: true },
      where:
        timerId === undefined
          ? { type: In(types) }
          : { type: In(types), timerId },
      order: { id: 'ASC' },
    });
    return rows.map((r) => r.payload);
  }

  /**
   * All reads share one REPEATABLE READ read-only snapshot, so a response never mixes two states of
   * the store. Loads run sequentially: a transaction is bound to one connection.
   */
  async load(raceId: string): Promise<RaceInput | null> {
    return this.dataSource.transaction('REPEATABLE READ', async (em) => {
      await em.query('SET TRANSACTION READ ONLY');
      const exists = await em
        .getRepository(EventEntity)
        .existsBy({ type: 'race', raceId });
      if (!exists) return null;
      const races = await this.payloads(em, ['race']);
      const timerEvents = await this.payloads(em, TIMER_TYPES);
      const replacements = await this.payloads(em, ['ring_replaced']);
      return toRaceInput([...races, ...timerEvents, ...replacements], raceId);
    });
  }

  /**
   * Timer events (arrival, power_on, clock_check) of one timer, or of every timer when `timerId` is
   * omitted. A single query, so it reads one consistent snapshot. Ids are compared verbatim.
   */
  async timerEvents(timerId?: string): Promise<TimerEvent[]> {
    return toTimerEvents(
      await this.payloads(this.dataSource.manager, TIMER_TYPES, timerId),
    );
  }

  /** All received races (for the UI and reviewers), sorted by raceId. */
  async listRaces(): Promise<{ raceId: string; releaseAt: number }[]> {
    const races = await this.payloads(this.dataSource.manager, ['race']);
    return races
      .flatMap((e) =>
        e.type === 'race' ? [{ raceId: e.raceId, releaseAt: e.releaseAt }] : [],
      )
      .sort((a, b) => (a.raceId < b.raceId ? -1 : a.raceId > b.raceId ? 1 : 0));
  }
}
