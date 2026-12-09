import { buildTimerClocks, type TimerClock } from './clock.js';
import { cmp } from './compare.js';
import { checkTimerIntegrity } from './integrity.js';
import {
  inferTimerLofts,
  timerLoftFor,
  uniqueArrivals,
  type Arrival,
  type LoftTier,
} from './lofts.js';
import { buildRingIndex } from './rings.js';
import { denoise, roundHalfUp2 } from './rounding.js';
import type { RaceDef, RingReplacement, TimerEvent } from './types.js';

export type EntryStatus =
  | 'finished'
  | 'pending_clock_check'
  | 'not_arrived'
  | 'ambiguous'
  | 'invalid_entry';

export interface Finish {
  timerId: string;
  seq: number;
  ringRead: string;
  rawClock: number;
  trueTime: number;
  offsetMs: number;
  loftTier: LoftTier;
  /** Spec §7: the recording timer's integrity verdict is `suspicious`. Never changes the result. */
  timerSuspicious: boolean;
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
  /** Sorted by ring, then loftId (independent of the stored entry order). */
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

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * Known true times of one timer's events in seq order (spec §6.4.2): arrivals with a known offset
 * (any race) and every clock_check's true_time. Answers bounds for an event at seq s.
 */
class KnownTimes {
  private readonly seqs: number[];
  private readonly prefixMax: number[];
  private readonly suffixMin: number[];

  constructor(points: { seq: number; time: number }[]) {
    const sorted = [...points].sort((a, b) => a.seq - b.seq);
    this.seqs = sorted.map((p) => p.seq);
    this.prefixMax = [];
    let max = -Infinity;
    for (const p of sorted) this.prefixMax.push((max = Math.max(max, p.time)));
    this.suffixMin = new Array<number>(sorted.length);
    let min = Infinity;
    for (let i = sorted.length - 1; i >= 0; i--)
      this.suffixMin[i] = min = Math.min(min, sorted[i].time);
  }

  /** First index whose seq is > s (strict) or >= s (non-strict). */
  private index(s: number, strict: boolean): number {
    let lo = 0;
    let hi = this.seqs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (strict ? this.seqs[mid] <= s : this.seqs[mid] < s) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Largest known time among events with seq < s (−Infinity if none). */
  lower(s: number): number {
    const i = this.index(s, false);
    return i > 0 ? this.prefixMax[i - 1] : -Infinity;
  }

  /** Smallest known time among events with seq > s (+Infinity if none). */
  upper(s: number): number {
    const i = this.index(s, true);
    return i < this.seqs.length ? this.suffixMin[i] : Infinity;
  }
}

interface TimerWalk {
  finish: Finish | null;
  /** Seqs of unknown-time candidates that precede the finish (or all of them if no finish). */
  unknownSeqs: number[];
}

/**
 * Spec §6.4.3 for one timer: walk candidates in seq order. Known time <= release → skip; the first
 * known time > release is the finish. Unknown-time candidates before it are collected; whether they
 * block is decided later against the best finish across timers.
 */
function walkTimer(
  candidates: Arrival[],
  clock: TimerClock,
  releaseAt: number,
  tier: LoftTier,
): TimerWalk {
  const unknownSeqs: number[] = [];
  for (const a of candidates) {
    const offset = clock.offsetFor(a.seq);
    if (offset === null) {
      unknownSeqs.push(a.seq);
      continue;
    }
    const trueTime = a.clock + offset;
    if (trueTime <= releaseAt) continue;
    return {
      finish: {
        timerId: a.timerId,
        seq: a.seq,
        ringRead: a.ring,
        rawClock: a.clock,
        trueTime,
        offsetMs: offset,
        loftTier: tier,
        timerSuspicious: false,
      },
      unknownSeqs,
    };
  }
  return { finish: null, unknownSeqs };
}

/** Spec §6.5: exact (unrounded) speed in m/min; ms precision. */
const exactSpeed = (distanceM: number, flightMs: number): number =>
  (distanceM * 60000) / flightMs;

/** Spec §6.5; null when the speed is not a finite number (absurd distance). */
function speedOf(distanceM: number, flightMs: number): number | null {
  const raw = exactSpeed(distanceM, flightMs);
  if (!Number.isFinite(raw)) return null;
  const rounded = roundHalfUp2(raw);
  return Number.isFinite(rounded) ? rounded : null;
}

/**
 * Pure function of its arguments. `clockToleranceMs` (spec §7, `CLOCK_TOLERANCE_MS`) only sets
 * `finish.timerSuspicious`; it never affects statuses, finishes or speeds.
 */
export function computeRaceReport(
  input: RaceInput,
  clockToleranceMs: number,
): RaceReport {
  const { race } = input;
  const rings = buildRingIndex(input.ringReplacements);
  const arrivals = uniqueArrivals(
    input.timerEvents.filter((e): e is Arrival => e.type === 'arrival'),
  );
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
    pushTo(perTimer, a.timerId, a);
  }
  for (const perTimer of byBird.values())
    for (const list of perTimer.values()) list.sort((x, y) => x.seq - y.seq);

  const timerIds = [
    ...new Set(
      arrivals.filter((a) => a.raceId === race.raceId).map((a) => a.timerId),
    ),
  ].sort(cmp);
  const timers = timerIds.map((timerId) => ({
    timerId,
    ...timerLoftFor(timerId, race, inferred),
  }));
  const timerLoft = new Map(timers.map((t) => [t.timerId, t]));

  // Known-time points per timer; the bound index is built lazily, only for timers with unknown candidates.
  const pointsByTimer = new Map<string, { seq: number; time: number }[]>();
  for (const a of arrivals) {
    const time = clocks.get(a.timerId)?.trueTime(a.seq, a.clock) ?? null;
    if (time !== null) pushTo(pointsByTimer, a.timerId, { seq: a.seq, time });
  }
  for (const e of input.timerEvents) {
    if (e.type === 'clock_check')
      pushTo(pointsByTimer, e.timerId, { seq: e.seq, time: e.trueTime });
  }
  const knownCache = new Map<string, KnownTimes>();
  const knownTimes = (timerId: string): KnownTimes => {
    let k = knownCache.get(timerId);
    if (!k)
      knownCache.set(
        timerId,
        (k = new KnownTimes(pointsByTimer.get(timerId) ?? [])),
      );
    return k;
  };

  // Spec §7: integrity verdict over all of a timer's events, computed once per timer on demand.
  const eventsByTimer = new Map<string, TimerEvent[]>();
  for (const e of input.timerEvents) pushTo(eventsByTimer, e.timerId, e);
  const suspicious = new Map<string, boolean>();
  const isSuspicious = (timerId: string): boolean => {
    let v = suspicious.get(timerId);
    if (v === undefined) {
      v =
        checkTimerIntegrity(
          timerId,
          eventsByTimer.get(timerId) ?? [],
          clockToleranceMs,
        ).verdict === 'suspicious';
      suspicious.set(timerId, v);
    }
    return v;
  };

  const entriesPerBird = new Map<string, number>();
  for (const e of race.entries) {
    const bird = rings.birdOf(e.ring);
    entriesPerBird.set(bird, (entriesPerBird.get(bird) ?? 0) + 1);
  }

  const entries = race.entries.map(({ ring, loftId }): EntryReport => {
    const bird = rings.birdOf(ring);
    const distanceM = Object.hasOwn(race.distancesM, loftId)
      ? race.distancesM[loftId]
      : null;
    const base = { ring, loftId, distanceM, finish: null, speedMPerMin: null };

    // Ambiguity is checked before distance validity: a shared bird makes every entry of it
    // ambiguous regardless of its own distance (spec §6.1); only unambiguous entries can be invalid.
    if ((entriesPerBird.get(bird) ?? 0) > 1)
      return { ...base, status: 'ambiguous' };
    if (distanceM === null || !Number.isFinite(distanceM) || distanceM <= 0)
      return { ...base, status: 'invalid_entry' };

    const walks: { timerId: string; walk: TimerWalk }[] = [];
    for (const [timerId, candidates] of byBird.get(bird) ??
      new Map<string, Arrival[]>()) {
      const resolved = timerLoft.get(timerId);
      const clock = clocks.get(timerId);
      if (
        !resolved ||
        !clock ||
        (resolved.loftId !== null && resolved.loftId !== loftId)
      )
        continue;
      walks.push({
        timerId,
        walk: walkTimer(candidates, clock, race.releaseAt, resolved.tier),
      });
    }

    let best: Finish | null = null;
    for (const {
      walk: { finish: f },
    } of walks) {
      if (
        f &&
        (!best ||
          f.trueTime < best.trueTime ||
          (f.trueTime === best.trueTime && cmp(f.timerId, best.timerId) < 0))
      )
        best = f;
    }

    // Spec §6.4.2–3: an unknown candidate is irrelevant if it provably happened at or before release
    // (upper bound) or at or after the best known finish (lower bound); otherwise it blocks.
    const bestTime = best ? best.trueTime : Infinity;
    const blocking = walks.some(({ timerId, walk }) =>
      walk.unknownSeqs.some((s) => {
        const k = knownTimes(timerId);
        return k.upper(s) > race.releaseAt && k.lower(s) < bestTime;
      }),
    );

    if (blocking) return { ...base, status: 'pending_clock_check' };
    if (!best) return { ...base, status: 'not_arrived' };
    const speed = speedOf(distanceM, best.trueTime - race.releaseAt);
    // Spec §6.5: a non-finite speed (absurd distance) makes the entry invalid instead of failing the race.
    if (speed === null) return { ...base, status: 'invalid_entry' };
    return {
      ...base,
      status: 'finished',
      finish: { ...best, timerSuspicious: isSuspicious(best.timerId) },
      speedMPerMin: speed,
    };
  });

  entries.sort((a, b) => cmp(a.ring, b.ring) || cmp(a.loftId, b.loftId));
  return { raceId: race.raceId, releaseAt: race.releaseAt, entries, timers };
}

type FinishedEntry = EntryReport & {
  status: 'finished';
  speedMPerMin: number;
  distanceM: number;
  finish: Finish;
};
const isFinished = (e: EntryReport): e is FinishedEntry =>
  e.status === 'finished' &&
  e.speedMPerMin !== null &&
  Number.isFinite(e.speedMPerMin) &&
  e.distanceM !== null &&
  e.finish !== null;

/**
 * Spec §5.2: finished entries only, sorted by exact (unrounded, 15 significant digits) speed desc, exact ties by ring asc
 * (plain code-unit comparison); the speed is rounded only for output. The exact speed is recomputed
 * from the entry's distance and finish, so it never leaves this function.
 */
export function toResults(
  report: RaceReport,
): { ring: string; speed_m_per_min: number }[] {
  return report.entries
    .filter(isFinished)
    .map((e) => ({
      e,
      exact: denoise(
        exactSpeed(e.distanceM, e.finish.trueTime - report.releaseAt),
      ),
    }))
    .sort((a, b) => b.exact - a.exact || cmp(a.e.ring, b.e.ring))
    .map(({ e }) => ({ ring: e.ring, speed_m_per_min: e.speedMPerMin }));
}
