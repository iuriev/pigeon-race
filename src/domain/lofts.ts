import type { RingIndex } from './rings.js';
import type { RaceDef, TimerEvent } from './types.js';

export type Arrival = Extract<TimerEvent, { type: 'arrival' }>;
export type LoftTier = 'explicit' | 'inferred' | 'unknown';

const cmp = (a: string | number, b: string | number): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One arrival per (timerId, seq). Ingestion already enforces this; the domain repeats it so that
 * duplicated input never changes a count. If two differ (should not happen), the smallest by
 * (raceId, ring, clock) wins, so the choice does not depend on input order.
 */
export function uniqueArrivals(arrivals: Arrival[]): Arrival[] {
  const byKey = new Map<string, Arrival>();
  for (const a of arrivals) {
    const key = `${a.timerId}\u0000${a.seq}`;
    const cur = byKey.get(key);
    if (!cur || (cmp(a.raceId, cur.raceId) || cmp(a.ring, cur.ring) || cmp(a.clock, cur.clock)) < 0) {
      byKey.set(key, a);
    }
  }
  return [...byKey.values()];
}

/**
 * Spec §6.2 tier 2 (ADR-0003). For each timer, count the loftId of the entry matched by every
 * arrival it recorded, across all races and including pre-release arrivals. An arrival counts only
 * if its race is known and its bird matches exactly one entry of that race. Unique maximum → that
 * loft; tie or no countable arrival → null. Every timer that has any arrival gets a key.
 */
export function inferTimerLofts(races: RaceDef[], arrivals: Arrival[], rings: RingIndex): Map<string, string | null> {
  // raceId -> bird -> loftIds of the entries with that bird
  const entriesByRace = new Map<string, Map<string, string[]>>();
  for (const race of races) {
    const byBird = new Map<string, string[]>();
    for (const e of race.entries) {
      const bird = rings.birdOf(e.ring);
      byBird.set(bird, [...(byBird.get(bird) ?? []), e.loftId]);
    }
    entriesByRace.set(race.raceId, byBird);
  }

  const counts = new Map<string, Map<string, number>>();
  for (const a of uniqueArrivals(arrivals)) {
    const perTimer = counts.get(a.timerId) ?? new Map<string, number>();
    counts.set(a.timerId, perTimer);
    const lofts = entriesByRace.get(a.raceId)?.get(rings.birdOf(a.ring));
    if (!lofts || lofts.length !== 1) continue;
    perTimer.set(lofts[0], (perTimer.get(lofts[0]) ?? 0) + 1);
  }

  const out = new Map<string, string | null>();
  for (const [timerId, perTimer] of counts) {
    let best: string | null = null;
    let bestCount = 0;
    let tie = false;
    for (const [loftId, n] of perTimer) {
      if (n > bestCount) {
        best = loftId;
        bestCount = n;
        tie = false;
      } else if (n === bestCount) {
        tie = true;
      }
    }
    out.set(timerId, tie ? null : best);
  }
  return out;
}

/** Spec §6.2: explicit iff timerId is an own key of race.distancesM, else inferred, else unknown. */
export function timerLoftFor(
  timerId: string,
  race: RaceDef,
  inferred: Map<string, string | null>,
): { loftId: string | null; tier: LoftTier } {
  if (Object.hasOwn(race.distancesM, timerId)) return { loftId: timerId, tier: 'explicit' };
  const loftId = inferred.get(timerId) ?? null;
  return loftId === null ? { loftId: null, tier: 'unknown' } : { loftId, tier: 'inferred' };
}
