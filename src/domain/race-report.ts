import { buildTimerClocks, type TimerClock } from './clock.js';
import { inferTimerLofts, timerLoftFor, uniqueArrivals, type Arrival, type LoftTier } from './lofts.js';
import { buildRingIndex } from './rings.js';
import { roundHalfUp2 } from './rounding.js';
import type { RaceDef, RingReplacement, TimerEvent } from './types.js';

export type EntryStatus = 'finished' | 'pending_clock_check' | 'not_arrived' | 'ambiguous' | 'invalid_entry';

export interface Finish {
  timerId: string;
  seq: number;
  ringRead: string;
  rawClock: number;
  trueTime: number;
  offsetMs: number;
  loftTier: LoftTier;
}

export interface EntryReport {
  ring: string;
  loftId: string;
  status: EntryStatus;
  distanceM: number | null;
  finish: Finish | null;
  /** Rounded to 2 decimals half-up; null unless finished. */
  speedMPerMin: number | null;
}

export interface RaceReport {
  raceId: string;
  releaseAt: number;
  /** In the order of race.entries. */
  entries: EntryReport[];
  /** Timers that recorded an arrival tagged with this race, sorted by timerId. */
  timers: { timerId: string; loftId: string | null; tier: LoftTier }[];
}

export interface RaceInput {
  race: RaceDef;
  allRaces: RaceDef[];
  timerEvents: TimerEvent[];
  ringReplacements: RingReplacement[];
}

const cmp = (a: string | number, b: string | number): number => (a < b ? -1 : a > b ? 1 : 0);

type TimerOutcome = { kind: 'pending' } | { kind: 'finish'; finish: Finish } | { kind: 'none' };

/**
 * Spec §6.4 step 2 for one timer: walk the bird's candidates in seq order. Unknown time → pending
 * (the true first entry might be this one); time <= release → skip; otherwise → finish.
 */
function walkTimer(candidates: Arrival[], clock: TimerClock | undefined, releaseAt: number, tier: LoftTier): TimerOutcome {
  for (const a of candidates) {
    const offset = clock ? clock.offsetFor(a.seq) : 0;
    if (offset === null) return { kind: 'pending' };
    const trueTime = a.clock + offset;
    if (trueTime <= releaseAt) continue;
    return {
      kind: 'finish',
      finish: { timerId: a.timerId, seq: a.seq, ringRead: a.ring, rawClock: a.clock, trueTime, offsetMs: offset, loftTier: tier },
    };
  }
  return { kind: 'none' };
}

export function computeRaceReport(input: RaceInput): RaceReport {
  const { race } = input;
  const rings = buildRingIndex(input.ringReplacements);
  const arrivals = uniqueArrivals(input.timerEvents.filter((e): e is Arrival => e.type === 'arrival'));
  // input.race goes last so it is the definition used for its raceId
  const inferred = inferTimerLofts([...input.allRaces, race], arrivals, rings);
  const clocks = buildTimerClocks(input.timerEvents);

  // Candidates of this race grouped by bird, then by timer, each list in seq order.
  const byBird = new Map<string, Map<string, Arrival[]>>();
  for (const a of arrivals) {
    if (a.raceId !== race.raceId) continue;
    const bird = rings.birdOf(a.ring);
    const perTimer = byBird.get(bird) ?? new Map<string, Arrival[]>();
    byBird.set(bird, perTimer);
    perTimer.set(a.timerId, [...(perTimer.get(a.timerId) ?? []), a]);
  }
  for (const perTimer of byBird.values()) for (const list of perTimer.values()) list.sort((x, y) => x.seq - y.seq);

  const timerIds = [...new Set(arrivals.filter((a) => a.raceId === race.raceId).map((a) => a.timerId))].sort(cmp);
  const timers = timerIds.map((timerId) => ({ timerId, ...timerLoftFor(timerId, race, inferred) }));
  const timerLoft = new Map(timers.map((t) => [t.timerId, t]));

  const entriesPerBird = new Map<string, number>();
  for (const e of race.entries) {
    const bird = rings.birdOf(e.ring);
    entriesPerBird.set(bird, (entriesPerBird.get(bird) ?? 0) + 1);
  }

  const entries = race.entries.map(({ ring, loftId }): EntryReport => {
    const bird = rings.birdOf(ring);
    const distanceM = Object.hasOwn(race.distancesM, loftId) ? race.distancesM[loftId] : null;
    const base = { ring, loftId, distanceM, finish: null, speedMPerMin: null };

    // Ambiguity is checked before distance validity: a shared bird makes every entry of it
    // ambiguous regardless of its own distance (spec §6.1); only unambiguous entries can be invalid.
    if ((entriesPerBird.get(bird) ?? 0) > 1) return { ...base, status: 'ambiguous' };
    if (distanceM === null || !Number.isFinite(distanceM) || distanceM <= 0) return { ...base, status: 'invalid_entry' };

    let pending = false;
    let best: Finish | null = null;
    for (const [timerId, candidates] of byBird.get(bird) ?? new Map<string, Arrival[]>()) {
      const resolved = timerLoft.get(timerId);
      if (!resolved || (resolved.loftId !== null && resolved.loftId !== loftId)) continue;
      const outcome = walkTimer(candidates, clocks.get(timerId), race.releaseAt, resolved.tier);
      if (outcome.kind === 'pending') pending = true;
      else if (outcome.kind === 'finish') {
        const f = outcome.finish;
        if (!best || f.trueTime < best.trueTime || (f.trueTime === best.trueTime && cmp(f.timerId, best.timerId) < 0)) best = f;
      }
    }

    // Spec §6.4 step 3: an unknown time is unbounded, so any pending eligible timer could be earlier.
    if (pending) return { ...base, status: 'pending_clock_check' };
    if (!best) return { ...base, status: 'not_arrived' };
    const minutes = (best.trueTime - race.releaseAt) / 60000;
    return { ...base, status: 'finished', finish: best, speedMPerMin: roundHalfUp2(distanceM / minutes) };
  });

  return { raceId: race.raceId, releaseAt: race.releaseAt, entries, timers };
}

/** Spec §5.2: finished entries only, speed desc, then ring asc (plain code-unit comparison). */
export function toResults(report: RaceReport): { ring: string; speed_m_per_min: number }[] {
  return report.entries
    .filter((e) => e.status === 'finished' && e.speedMPerMin !== null)
    .map((e) => ({ ring: e.ring, speed_m_per_min: e.speedMPerMin as number }))
    .sort((a, b) => b.speed_m_per_min - a.speed_m_per_min || cmp(a.ring, b.ring));
}
