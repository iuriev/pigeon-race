import type { RaceInput } from '../domain/race-report.js';
import type { RaceDef, RingReplacement, TimerEvent } from '../domain/types.js';
import type { NormalizedEvent } from '../protocol/normalize.js';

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
