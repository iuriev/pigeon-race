import { cmp } from './compare.js';
import type { RingIndex } from './rings.js';
import type { RaceDef, TimerEvent } from './types.js';

export type Arrival = Extract<TimerEvent, { type: 'arrival' }>;
export type LoftTier = 'explicit' | 'inferred' | 'unknown';

/**
 * One arrival per (timerId, seq). Ingestion already enforces this; the domain repeats it so that
 * duplicated input never changes a result. If two differ (should not happen), the smallest by
 * (raceId, ring, clock) wins, so the choice does not depend on input order (a null raceId sorts first).
 */
/** Null (no race) sorts before every race id; otherwise plain code-unit order. */
const cmpRaceId = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? -1 : b === null ? 1 : cmp(a, b);

export function uniqueArrivals(arrivals: Arrival[]): Arrival[] {
  const byKey = new Map<string, Arrival>();
  for (const a of arrivals) {
    const key = `${a.timerId}\u0000${a.seq}`;
    const cur = byKey.get(key);
    if (
      !cur ||
      (cmpRaceId(a.raceId, cur.raceId) ||
        cmp(a.ring, cur.ring) ||
        cmp(a.clock, cur.clock)) < 0
    ) {
      byKey.set(key, a);
    }
  }
  return [...byKey.values()];
}

/**
 * Spec §6.2 tier 2 (ADR-0003). Per timer and loft, count the distinct (raceId, bird) pairs of entered
 * birds the timer recorded across all races (pre-release arrivals included); an arrival counts only
 * if its race is known (an arrival without a race never counts) and its bird matches exactly one
 * entry of that race. Unique maximum → that
 * loft. On a tie, drop tied lofts that are another timer's unique-maximum loft; if exactly one tied
 * loft remains it wins, else null (single pass). Every timer that has any arrival gets a key.
 */
export function inferTimerLofts(
  races: RaceDef[],
  arrivals: Arrival[],
  rings: RingIndex,
): Map<string, string | null> {
  // raceId -> bird -> loftIds of the entries with that bird
  const entriesByRace = new Map<string, Map<string, string[]>>();
  for (const race of races) {
    const byBird = new Map<string, string[]>();
    for (const e of race.entries) {
      const bird = rings.birdOf(e.ring);
      const list = byBird.get(bird);
      if (list) list.push(e.loftId);
      else byBird.set(bird, [e.loftId]);
    }
    entriesByRace.set(race.raceId, byBird);
  }

  // timerId -> loftId -> set of "raceId\0bird"
  const pairs = new Map<string, Map<string, Set<string>>>();
  for (const a of arrivals) {
    const perTimer = pairs.get(a.timerId) ?? new Map<string, Set<string>>();
    pairs.set(a.timerId, perTimer);
    if (a.raceId === null) continue;
    const bird = rings.birdOf(a.ring);
    const lofts = entriesByRace.get(a.raceId)?.get(bird);
    if (!lofts || lofts.length !== 1) continue;
    const set = perTimer.get(lofts[0]) ?? new Set<string>();
    perTimer.set(lofts[0], set);
    set.add(`${a.raceId}\u0000${bird}`);
  }

  // Pass 1: the lofts with the maximum count, per timer.
  const top = new Map<string, string[]>();
  for (const [timerId, perTimer] of pairs) {
    let best: string[] = [];
    let bestCount = 0;
    for (const [loftId, set] of perTimer) {
      if (set.size > bestCount) {
        best = [loftId];
        bestCount = set.size;
      } else if (set.size === bestCount) {
        best.push(loftId);
      }
    }
    top.set(timerId, best);
  }
  const claimed = new Set<string>();
  for (const lofts of top.values())
    if (lofts.length === 1) claimed.add(lofts[0]);

  // Pass 2 (tie-break, uses only pass-1 results): a tied timer is never a unique maximum itself,
  // so every claimed loft belongs to another timer.
  const out = new Map<string, string | null>();
  for (const [timerId, lofts] of top) {
    if (lofts.length <= 1) {
      out.set(timerId, lofts[0] ?? null);
      continue;
    }
    const remaining = lofts.filter((l) => !claimed.has(l));
    out.set(timerId, remaining.length === 1 ? remaining[0] : null);
  }
  return out;
}

/** Spec §6.2: explicit iff timerId is an own key of race.distancesM, else inferred, else unknown. */
export function timerLoftFor(
  timerId: string,
  race: RaceDef,
  inferred: Map<string, string | null>,
): { loftId: string | null; tier: LoftTier } {
  if (Object.hasOwn(race.distancesM, timerId))
    return { loftId: timerId, tier: 'explicit' };
  const loftId = inferred.get(timerId) ?? null;
  return loftId === null
    ? { loftId: null, tier: 'unknown' }
    : { loftId, tier: 'inferred' };
}
