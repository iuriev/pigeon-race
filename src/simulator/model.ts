import type { RawEvent } from '../protocol/normalize.js';
import {
  buildExpected,
  exactSpeed2,
  type ExpectedResult,
  type TrueFinish,
} from './oracle.js';

// ---------------------------------------------------------------------------------------------
// Seeded PRNG (mulberry32). Math.random is never used, so a seed reproduces a whole season.
// ---------------------------------------------------------------------------------------------

export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [min, max]. */
  int(min: number, max: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: T[]): T[];
}

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number =>
    min + Math.floor(next() * (max - min + 1));
  return {
    next,
    int,
    chance: (p) => next() < p,
    pick: (items) => {
      if (items.length === 0) throw new RangeError('pick from empty list');
      return items[int(0, items.length - 1)];
    },
    shuffle: (items) => {
      for (let i = items.length - 1; i > 0; i--) {
        const j = int(0, i);
        [items[i], items[j]] = [items[j], items[i]];
      }
      return items;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Race model
// ---------------------------------------------------------------------------------------------

export const LOFTS = [
  'sim-loft-01',
  'sim-loft-02',
  'sim-loft-03',
  'sim-loft-04',
  'sim-loft-05',
  'sim-loft-06',
] as const;
/**
 * Timers that may lose power. Each starts every race with power_on + an honest clock_check, so its
 * clock state is known whatever earlier races or earlier simulator runs left behind (the DB persists).
 */
export const OUTAGE_POOL: readonly string[] = LOFTS.slice(0, 3);
/**
 * Timers that never lose power, in any run: their clock is always in segment 0 (offset 0 per brief).
 * The tamper scenario happens here, and the clock is set back afterwards so later races stay correct.
 */
export const TAMPER_POOL: readonly string[] = LOFTS.slice(3);

export const CLOCK_EPOCH = Date.UTC(2000, 0, 1);
export const SEQ_BLOCK = 1000;
export const TAMPER_SHIFT_MS = 7 * 60_000;
const MIN = 60_000;
const SEC = 1000;

export interface RaceTruth {
  raceId: string;
  releaseAt: number;
  lostRings: string[];
  lateReplaced: { oldRing: string; newRing: string };
  neverReported: { oldRing: string; newRing: string };
  foreignVisit: { ring: string; homeLoft: string; visitedLoft: string };
  outageTimer: string;
  tamperTimer: string;
  /** True time of each timer event, keyed `${timer_id}#${seq}`. */
  trueTimes: Record<string, number>;
}

export interface GeneratedRace {
  raceId: string;
  /** Natural (true-time) order: race first, timer events by time, ring_replaced last. */
  events: RawEvent[];
  expected: ExpectedResult[];
  truth: RaceTruth;
}

interface Bird {
  entryRing: string;
  /** Ring the timer actually reads (differs after an unreported/late ring replacement). */
  readRing: string;
  loft: string;
  lost: boolean;
  flightMs: number;
}

type TimerRecord =
  | { kind: 'arrival'; timer: string; t: number; ring: string; bird?: Bird }
  | { kind: 'power_on'; timer: string; t: number }
  | { kind: 'clock_check'; timer: string; t: number };

const KIND_ORDER = { power_on: 0, clock_check: 1, arrival: 2 } as const;

/** Clock of one timer as a step function: clock(t) = t + delta of the last step with from <= t. */
class TimerClock {
  private readonly steps: { from: number; delta: number }[] = [];
  set(from: number, delta: number): void {
    this.steps.push({ from, delta });
    this.steps.sort((a, b) => a.from - b.from);
  }
  read(t: number): number {
    let delta = 0;
    for (const s of this.steps) if (s.from <= t) delta = s.delta;
    return t + delta;
  }
}

function iso(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

export function raceIdOf(runId: string, raceNo: number): string {
  return `sim-${runId}-${String(raceNo).padStart(4, '0')}`;
}

export function seqBaseOf(runId: string, raceNo: number): number {
  return parseInt(runId, 36) + (raceNo - 1) * SEQ_BLOCK;
}

/**
 * Generates one race with known true times and the brief's real-world quirks.
 * `startAt` is the release time (epoch ms). Ground truth comes from the model, never from src/domain.
 */
export function generateRace(
  rng: Rng,
  runId: string,
  raceNo: number,
  startAt: number,
  /** First seq of this race's block; main passes a value persisted across runs. */
  seqBase: number = seqBaseOf(runId, raceNo),
): GeneratedRace {
  const releaseAt = startAt;
  const raceId = raceIdOf(runId, raceNo);
  const ringPrefix = `UA-${runId}-${String(raceNo).padStart(4, '0')}`;

  // Distances: whole metres, 40–250 km, distinct.
  const distances: Record<string, number> = {};
  const usedDistances = new Set<number>();
  for (const loft of LOFTS) {
    let d: number;
    do d = rng.int(40_000, 250_000);
    while (usedDistances.has(d));
    usedDistances.add(d);
    distances[loft] = d;
  }

  // Birds: 3–5 per loft, ~10 % lost.
  const birds: Bird[] = [];
  LOFTS.forEach((loft, li) => {
    const n = rng.int(3, 5);
    for (let j = 1; j <= n; j++) {
      const ring = `${ringPrefix}-${li + 1}${String(j).padStart(2, '0')}`;
      birds.push({
        entryRing: ring,
        readRing: ring,
        loft,
        lost: rng.chance(0.1),
        flightMs: 0,
      });
    }
  });

  const outageTimer = rng.pick(OUTAGE_POOL);
  const tamperTimer = rng.pick(TAMPER_POOL);

  // Special birds: distinct and never lost.
  const pool = rng.shuffle([...birds]);
  const lateBird = pool[0];
  const neverBird = pool[1];
  const foreignBird = pool[2];
  for (const b of [lateBird, neverBird, foreignBird]) b.lost = false;
  lateBird.readRing = `${lateBird.entryRing}-R`;
  neverBird.readRing = `${neverBird.entryRing}-R`;

  // True flight times; nudged by whole ms until every rounded speed in the race is distinct,
  // so the expected order cannot depend on how ties or 15-digit noise are handled.
  const usedSpeeds = new Set<number>();
  for (const b of birds) {
    if (b.lost) continue;
    const speed = 800 + rng.next() * 700;
    b.flightMs = Math.round((distances[b.loft] * 60_000) / speed);
    while (usedSpeeds.has(exactSpeed2(distances[b.loft], b.flightMs)))
      b.flightMs += 1;
    usedSpeeds.add(exactSpeed2(distances[b.loft], b.flightMs));
  }

  const records: TimerRecord[] = [];
  const arrival = (
    timer: string,
    t: number,
    ring: string,
    bird?: Bird,
  ): void => {
    records.push({ kind: 'arrival', timer, t, ring, bird });
  };

  // Home finishes and repeated entries of the same bird.
  for (const b of birds) {
    if (b.lost) continue;
    const finish = releaseAt + b.flightMs;
    arrival(b.loft, finish, b.readRing, b);
    if (b === lateBird || rng.chance(0.3)) {
      let t = finish;
      for (let k = rng.int(1, 2); k > 0; k--) {
        t += rng.int(1, 60) * MIN + rng.int(0, 999);
        arrival(b.loft, t, b.readRing, b);
      }
    }
  }

  // Arrivals before release (ignored by the rules): 1–3 entered birds, lost ones included.
  const preRelease = rng.shuffle([...birds]).slice(0, rng.int(1, 3));
  if (!preRelease.includes(lateBird)) preRelease.push(lateBird);
  for (const b of preRelease) {
    arrival(
      b.loft,
      releaseAt - rng.int(10, 120) * MIN - rng.int(0, 59) * SEC,
      b.readRing,
      b,
    );
  }

  // Home birds that were not entered.
  for (let k = 1, n = rng.int(1, 3); k <= n; k++) {
    const ring = `NE-${runId}-${String(raceNo).padStart(4, '0')}-${k}`;
    const loft = rng.pick(LOFTS);
    arrival(
      loft,
      releaseAt + rng.int(25, 300) * MIN + rng.int(0, 59_999),
      ring,
    );
    if (rng.chance(0.5))
      arrival(loft, releaseAt - rng.int(10, 120) * MIN, ring);
  }

  // Foreign visit: the bird first drops into a neighbour's loft, then reaches home.
  const foreignLofts = LOFTS.filter(
    (l) => l !== foreignBird.loft && l !== outageTimer,
  );
  const visitedLoft = rng.pick(foreignLofts);
  const visitAt =
    releaseAt + Math.floor(foreignBird.flightMs * (0.5 + rng.next() * 0.4));
  arrival(visitedLoft, visitAt, foreignBird.readRing);

  // Every outage-pool timer is switched on and checked by the judge at basketing.
  const clocks = new Map<string, TimerClock>(
    LOFTS.map((l) => [l, new TimerClock()]),
  );
  for (const timer of OUTAGE_POOL) {
    const onAt = releaseAt - 4 * 60 * MIN + rng.int(0, 10) * MIN;
    const sentAt = onAt + rng.int(5, 120) * SEC;
    clocks.get(timer)!.set(onAt, CLOCK_EPOCH - onAt);
    records.push({ kind: 'power_on', timer, t: sentAt });
    records.push({
      kind: 'clock_check',
      timer,
      t: releaseAt - 3 * 60 * MIN + rng.int(0, 30) * MIN,
    });
  }

  // Mid-race outage: power off shortly after release, back on before any bird can reach that loft.
  const offAt = releaseAt + rng.int(2, 5) * MIN;
  const backAt = offAt + rng.int(3, 12) * MIN + rng.int(0, 59) * SEC;
  const outageArrivals = records.filter(
    (r) => r.timer === outageTimer && r.kind === 'arrival' && r.t > releaseAt,
  );
  const powerOnAt = backAt + rng.int(5, 90) * SEC;
  // An arrival before the power_on record would get a smaller seq than power_on although the clock
  // was already reset, so the whole window up to the power_on itself must be free of arrivals.
  if (outageArrivals.some((r) => r.t <= powerOnAt)) {
    throw new Error(
      'model invariant: an arrival falls inside the outage window',
    );
  }
  clocks.get(outageTimer)!.set(backAt, CLOCK_EPOCH - backAt);
  records.push({ kind: 'power_on', timer: outageTimer, t: powerOnAt });
  const lastOutageArrival = Math.max(
    backAt + 20 * MIN,
    ...outageArrivals.map((r) => r.t),
  );
  records.push({
    kind: 'clock_check',
    timer: outageTimer,
    t: lastOutageArrival + rng.int(10, 60) * MIN + rng.int(0, 59) * SEC,
  });

  // Tamper: after the race the clock is moved +7 min, the judge checks it, then it is set back.
  const lastTamperEvent = Math.max(
    releaseAt + 30 * MIN,
    ...records.filter((r) => r.timer === tamperTimer).map((r) => r.t),
  );
  const tamperAt = lastTamperEvent + rng.int(5, 30) * MIN;
  const tamperCheckAt = tamperAt + rng.int(5, 30) * MIN + rng.int(0, 59) * SEC;
  clocks.get(tamperTimer)!.set(tamperAt, TAMPER_SHIFT_MS);
  clocks.get(tamperTimer)!.set(tamperCheckAt + MIN, 0);
  records.push({ kind: 'clock_check', timer: tamperTimer, t: tamperCheckAt });

  // Timer events: seq follows true time within each timer and continues from a run-based block.
  records.sort((a, b) => a.t - b.t || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  const nextSeq = new Map<string, number>();
  const trueTimes: Record<string, number> = {};
  const timerEvents: RawEvent[] = records.map((r) => {
    const seq = nextSeq.get(r.timer) ?? seqBase;
    if (seq - seqBase >= SEQ_BLOCK)
      throw new Error(`model invariant: seq block exhausted for ${r.timer}`);
    nextSeq.set(r.timer, seq + 1);
    trueTimes[`${r.timer}#${seq}`] = r.t;
    const clock = iso(clocks.get(r.timer)!.read(r.t));
    switch (r.kind) {
      case 'arrival':
        return {
          type: 'arrival',
          timer_id: r.timer,
          seq,
          race_id: raceId,
          ring: r.ring,
          clock,
        };
      case 'power_on':
        return { type: 'power_on', timer_id: r.timer, seq, clock };
      case 'clock_check':
        return {
          type: 'clock_check',
          timer_id: r.timer,
          seq,
          clock,
          true_time: iso(r.t),
        };
    }
  });

  const raceEvent: RawEvent = {
    type: 'race',
    race_id: raceId,
    release_at: iso(releaseAt),
    entries: birds.map((b) => ({ ring: b.entryRing, loft_id: b.loft })),
    distances_m: distances,
  };
  const lateReplaced = {
    oldRing: lateBird.entryRing,
    newRing: lateBird.readRing,
  };
  const ringReplaced: RawEvent = {
    type: 'ring_replaced',
    old_ring: lateReplaced.oldRing,
    new_ring: lateReplaced.newRing,
  };

  // Ground truth: each entered bird's first true arrival in its own loft strictly after release.
  // The never-reported bird cannot be tied to its entry by anyone, so it is not expected.
  const finishes: TrueFinish[] = [];
  for (const b of birds) {
    if (b === neverBird) continue;
    const home = records
      .filter(
        (r) =>
          r.kind === 'arrival' &&
          r.bird === b &&
          r.timer === b.loft &&
          r.t > releaseAt,
      )
      .map((r) => r.t);
    if (home.length === 0) continue;
    finishes.push({
      ring: b.entryRing,
      distanceM: distances[b.loft],
      flightMs: Math.min(...home) - releaseAt,
    });
  }

  return {
    raceId,
    events: [raceEvent, ...timerEvents, ringReplaced],
    expected: buildExpected(finishes),
    truth: {
      raceId,
      releaseAt,
      lostRings: birds.filter((b) => b.lost).map((b) => b.entryRing),
      lateReplaced,
      neverReported: {
        oldRing: neverBird.entryRing,
        newRing: neverBird.readRing,
      },
      foreignVisit: {
        ring: foreignBird.entryRing,
        homeLoft: foreignBird.loft,
        visitedLoft,
      },
      outageTimer,
      tamperTimer,
      trueTimes,
    },
  };
}
