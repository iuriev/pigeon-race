import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RaceInput } from '../../src/domain/race-report.js';
import type {
  RaceDef,
  RingReplacement,
  TimerEvent,
} from '../../src/domain/types.js';
import {
  idempotencyKey,
  type NormalizedEvent,
  type RawEvent,
} from '../../src/protocol/normalize.js';
import { parseEvent } from '../../src/protocol/parse-event.js';

export interface ExpectedResult {
  ring: string;
  speed_m_per_min: number;
}

export interface Scenario {
  /** File name without extension, e.g. `01-basic`. */
  file: string;
  name: string;
  /** The brief fact the scenario exercises. */
  fact: string;
  /** Hand arithmetic behind `expected`. */
  notes: string[];
  /** Raw protocol events (wire format), in a deliberate delivery order. */
  events: RawEvent[];
  /** race_id -> results exactly as GET /races/{race_id}/results must return them. */
  expected: Record<string, ExpectedResult[]>;
}

const DIR = import.meta.dirname;

export function loadScenarios(): Scenario[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({
      file: f.slice(0, -'.json'.length),
      ...(JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Omit<
        Scenario,
        'file'
      >),
    }));
}

/** Parse + dedup by idempotency key, keeping the first occurrence (mirrors the event store). */
function normalizeAll(events: RawEvent[]): NormalizedEvent[] {
  const byKey = new Map<string, NormalizedEvent>();
  for (const raw of events) {
    const parsed = parseEvent(raw);
    if (!parsed.ok)
      throw new Error(
        `fixture event rejected: ${parsed.errors.join('; ')} in ${JSON.stringify(raw)}`,
      );
    const key = idempotencyKey(parsed.event);
    if (!byKey.has(key)) byKey.set(key, parsed.event);
  }
  return [...byKey.values()];
}

/** Builds the domain input for one race from raw protocol events. Throws if the race event is missing. */
export function toRaceInput(events: RawEvent[], raceId: string): RaceInput {
  const allRaces: RaceDef[] = [];
  const timerEvents: TimerEvent[] = [];
  const ringReplacements: RingReplacement[] = [];
  for (const e of normalizeAll(events)) {
    switch (e.type) {
      case 'race':
        allRaces.push({
          raceId: e.raceId,
          releaseAt: e.releaseAt,
          entries: e.entries.map((x) => ({ ring: x.ring, loftId: x.loftId })),
          distancesM: { ...e.distancesM },
        });
        break;
      case 'arrival':
        timerEvents.push({
          type: 'arrival',
          timerId: e.timerId,
          seq: e.seq,
          raceId: e.raceId,
          ring: e.ring,
          clock: e.clock,
        });
        break;
      case 'power_on':
        timerEvents.push({
          type: 'power_on',
          timerId: e.timerId,
          seq: e.seq,
          clock: e.clock,
        });
        break;
      case 'clock_check':
        timerEvents.push({
          type: 'clock_check',
          timerId: e.timerId,
          seq: e.seq,
          clock: e.clock,
          trueTime: e.trueTime,
        });
        break;
      case 'ring_replaced':
        ringReplacements.push({ oldRing: e.oldRing, newRing: e.newRing });
        break;
    }
  }
  const race = allRaces.find((r) => r.raceId === raceId);
  if (!race) throw new Error(`no race event for ${raceId}`);
  return { race, allRaces, timerEvents, ringReplacements };
}
