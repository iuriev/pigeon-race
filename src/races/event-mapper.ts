import type { RaceInput } from '../domain/race-report.js';
import type { RaceDef, RingReplacement, TimerEvent } from '../domain/types.js';
import type { NormalizedEvent } from '../protocol/normalize.js';

type StoredTimerEvent = Extract<
  NormalizedEvent,
  { type: 'arrival' | 'power_on' | 'clock_check' }
>;

/** Maps one stored timer payload to the domain TimerEvent (instants stay epoch-ms). */
export function toTimerEvent(e: StoredTimerEvent): TimerEvent {
  switch (e.type) {
    case 'arrival':
      return {
        type: 'arrival',
        timerId: e.timerId,
        seq: e.seq,
        raceId: e.raceId,
        ring: e.ring,
        clock: e.clock,
      };
    case 'power_on':
      return {
        type: 'power_on',
        timerId: e.timerId,
        seq: e.seq,
        clock: e.clock,
      };
    case 'clock_check':
      return {
        type: 'clock_check',
        timerId: e.timerId,
        seq: e.seq,
        clock: e.clock,
        trueTime: e.trueTime,
      };
  }
}

/** Timer payloads only, mapped to domain events; any other stored type is ignored. */
export function toTimerEvents(payloads: NormalizedEvent[]): TimerEvent[] {
  return payloads.flatMap((e) =>
    e.type === 'arrival' || e.type === 'power_on' || e.type === 'clock_check'
      ? [toTimerEvent(e)]
      : [],
  );
}

/**
 * Maps stored event payloads (NormalizedEvent JSON; instants are already epoch-ms numbers) to the
 * domain input for one race. Pure and order-preserving. Returns null when `raceId` has no race
 * event (spec §5.2: such a race is unknown). Ids are compared verbatim (spec §5.1).
 */
export function toRaceInput(
  payloads: NormalizedEvent[],
  raceId: string,
): RaceInput | null {
  const allRaces: RaceDef[] = [];
  const timerEvents: TimerEvent[] = [];
  const ringReplacements: RingReplacement[] = [];
  for (const e of payloads) {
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
      case 'power_on':
      case 'clock_check':
        timerEvents.push(toTimerEvent(e));
        break;
      case 'ring_replaced':
        ringReplacements.push({ oldRing: e.oldRing, newRing: e.newRing });
        break;
      default: {
        const unexpected: never = e;
        throw new Error(
          `unexpected stored event type: ${JSON.stringify((unexpected as { type?: unknown }).type)}`,
        );
      }
    }
  }
  const race = allRaces.find((r) => r.raceId === raceId);
  return race ? { race, allRaces, timerEvents, ringReplacements } : null;
}
