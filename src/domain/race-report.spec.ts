import { describe, expect, it } from 'vitest';
import {
  computeRaceReport,
  toResults,
  type EntryReport,
  type RaceReport,
} from './race-report.js';
import type { RaceDef, RingReplacement, TimerEvent } from './types.js';

const t = (iso: string) => Date.parse(iso);
const RELEASE = t('2026-06-01T06:00:00Z');
const at = (hhmmss: string) => t(`2026-06-01T${hhmmss}Z`);

const race = (
  entries: [ring: string, loftId: string][],
  distancesM: Record<string, number> = { A: 60000, B: 45500, C: 100000 },
  raceId = 'R1',
): RaceDef => ({
  raceId,
  releaseAt: RELEASE,
  entries: entries.map(([ring, loftId]) => ({ ring, loftId })),
  distancesM,
});
const arrival = (
  timerId: string,
  seq: number,
  ring: string,
  clock: number,
  raceId = 'R1',
): TimerEvent => ({
  type: 'arrival',
  timerId,
  seq,
  raceId,
  ring,
  clock,
});
const powerOn = (timerId: string, seq: number, clock: number): TimerEvent => ({
  type: 'power_on',
  timerId,
  seq,
  clock,
});
const check = (
  timerId: string,
  seq: number,
  clock: number,
  trueTime: number,
): TimerEvent => ({
  type: 'clock_check',
  timerId,
  seq,
  clock,
  trueTime,
});

const report = (
  r: RaceDef,
  timerEvents: TimerEvent[],
  ringReplacements: RingReplacement[] = [],
  allRaces: RaceDef[] = [r],
): RaceReport =>
  computeRaceReport(
    { race: r, allRaces, timerEvents, ringReplacements },
    TOLERANCE,
  );
const TOLERANCE = 2000;
const entry = (rep: RaceReport, ring: string): EntryReport => {
  const e = rep.entries.find((x) => x.ring === ring);
  if (!e) throw new Error(`no entry ${ring}`);
  return e;
};

const ABC = race([
  ['a', 'A'],
  ['b', 'B'],
  ['c', 'C'],
]);

describe('computeRaceReport / toResults', () => {
  it('computes speeds for the basic case and sorts by speed desc', () => {
    const rep = report(ABC, [
      arrival('A', 1, 'a', at('07:00:00')),
      arrival('B', 1, 'b', at('06:50:00')),
      arrival('C', 1, 'c', at('07:21:00')),
    ]);
    expect(entry(rep, 'a').speedMPerMin).toBe(1000);
    expect(entry(rep, 'b').speedMPerMin).toBe(910);
    expect(entry(rep, 'c').speedMPerMin).toBe(1234.57);
    expect(toResults(rep)).toEqual([
      { ring: 'c', speed_m_per_min: 1234.57 },
      { ring: 'a', speed_m_per_min: 1000 },
      { ring: 'b', speed_m_per_min: 910 },
    ]);
    expect(entry(rep, 'a')).toEqual({
      ring: 'a',
      loftId: 'A',
      status: 'finished',
      distanceM: 60000,
      speedMPerMin: 1000,
      finish: {
        timerId: 'A',
        seq: 1,
        ringRead: 'a',
        rawClock: at('07:00:00'),
        trueTime: at('07:00:00'),
        offsetMs: 0,
        loftTier: 'explicit',
        timerSuspicious: false,
      },
    });
    expect(rep.raceId).toBe('R1');
    expect(rep.releaseAt).toBe(RELEASE);
    expect(rep.entries.map((e) => e.ring)).toEqual(['a', 'b', 'c']);
  });

  it('skips a pre-release entry and uses the first post-release one', () => {
    const rep = report(ABC, [
      arrival('A', 1, 'a', at('05:50:00')),
      arrival('A', 2, 'a', at('07:00:00')),
    ]);
    expect(entry(rep, 'a').status).toBe('finished');
    expect(entry(rep, 'a').speedMPerMin).toBe(1000);
  });

  it('ignores repeated entries after the finish', () => {
    const rep = report(ABC, [
      arrival('A', 1, 'a', at('07:00:00')),
      arrival('A', 2, 'a', at('07:05:00')),
    ]);
    expect(entry(rep, 'a').speedMPerMin).toBe(1000);
    expect(entry(rep, 'a').finish?.seq).toBe(1);
  });

  it('treats an arrival exactly at the release instant as not a finish', () => {
    const rep = report(ABC, [arrival('A', 1, 'a', RELEASE)]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'not_arrived',
      finish: null,
      speedMPerMin: null,
      distanceM: 60000,
    });
    expect(toResults(rep)).toEqual([]);
  });

  it('ignores arrivals of rings that are not entered', () => {
    const rep = report(ABC, [
      arrival('A', 1, 'zz', at('06:30:00')),
      arrival('A', 2, 'a', at('07:00:00')),
    ]);
    expect(rep.entries.map((e) => e.ring)).toEqual(['a', 'b', 'c']);
    expect(toResults(rep)).toEqual([{ ring: 'a', speed_m_per_min: 1000 }]);
  });

  it('does not finish R1 from an arrival tagged with race R2 for the same ring', () => {
    const r2 = race([['a', 'A']], { A: 60000 }, 'R2');
    const rep = report(
      ABC,
      [arrival('A', 1, 'a', at('06:30:00'), 'R2')],
      [],
      [ABC, r2],
    );
    expect(entry(rep, 'a').status).toBe('not_arrived');
    expect(toResults(rep)).toEqual([]);
  });

  it('ignores a foreign-loft visit when the timer loft is explicit', () => {
    const rep = report(ABC, [
      arrival('B', 1, 'a', at('06:40:00')), // would be 1500 m/min
      arrival('A', 1, 'a', at('07:00:00')),
    ]);
    expect(entry(rep, 'a').speedMPerMin).toBe(1000);
    expect(entry(rep, 'a').finish).toMatchObject({
      timerId: 'A',
      loftTier: 'explicit',
    });
    expect(rep.timers).toEqual([
      { timerId: 'A', loftId: 'A', tier: 'explicit' },
      { timerId: 'B', loftId: 'B', tier: 'explicit' },
    ]);
  });

  it('ignores a foreign-loft visit when the timer loft is inferred', () => {
    const r0 = race(
      [
        ['a', 'A'],
        ['b', 'B'],
      ],
      { A: 60000, B: 45500 },
      'R0',
    );
    const r1 = race(
      [
        ['a', 'A'],
        ['b', 'B'],
      ],
      { A: 60000, B: 45500 },
    );
    const rep = report(
      r1,
      [
        arrival('T-a', 1, 'a', at('07:00:00'), 'R0'),
        arrival('T-b', 1, 'b', at('06:50:00'), 'R0'),
        arrival('T-b', 2, 'a', at('06:40:00')), // foreign visit, would be 1500 m/min
        arrival('T-b', 3, 'b', at('06:50:00')),
        arrival('T-a', 2, 'a', at('07:00:00')),
      ],
      [],
      [r0, r1],
    );
    expect(entry(rep, 'a').speedMPerMin).toBe(1000);
    expect(entry(rep, 'a').finish).toMatchObject({
      timerId: 'T-a',
      seq: 2,
      loftTier: 'inferred',
    });
    expect(entry(rep, 'b').speedMPerMin).toBe(910);
    expect(rep.timers).toEqual([
      { timerId: 'T-a', loftId: 'A', tier: 'inferred' },
      { timerId: 'T-b', loftId: 'B', tier: 'inferred' },
    ]);
  });

  it('falls back to ring-only matching for an unknown-tier timer', () => {
    // X saw one A bird and one B bird: tie -> loft unknown -> both arrivals count
    const rep = report(ABC, [
      arrival('X', 1, 'a', at('07:00:00')),
      arrival('X', 2, 'b', at('06:50:00')),
    ]);
    expect(rep.timers).toEqual([
      { timerId: 'X', loftId: null, tier: 'unknown' },
    ]);
    expect(entry(rep, 'a').finish).toMatchObject({
      timerId: 'X',
      loftTier: 'unknown',
    });
    expect(toResults(rep)).toEqual([
      { ring: 'a', speed_m_per_min: 1000 },
      { ring: 'b', speed_m_per_min: 910 },
    ]);
  });

  it('marks a bird pending when an outage arrival without a check precedes the finish', () => {
    const rep = report(ABC, [
      powerOn('A', 10, 0),
      arrival('A', 11, 'a', 12345),
      arrival('B', 1, 'b', at('06:50:00')),
    ]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'pending_clock_check',
      finish: null,
      speedMPerMin: null,
    });
    expect(toResults(rep)).toEqual([{ ring: 'b', speed_m_per_min: 910 }]);
  });

  it('does not block a known finish with a later-seq unknown arrival', () => {
    const rep = report(ABC, [
      arrival('A', 1, 'a', at('07:00:00')),
      powerOn('A', 2, 0),
      arrival('A', 3, 'a', 500),
    ]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'finished',
      speedMPerMin: 1000,
    });
  });

  it('corrects the clock once the check arrives', () => {
    const rep = report(ABC, [
      powerOn('A', 10, 0),
      arrival('A', 11, 'a', 1_000_000),
      check('A', 12, 2_000_000, at('07:00:00') + 1_000_000),
    ]);
    expect(entry(rep, 'a').status).toBe('finished');
    expect(entry(rep, 'a').speedMPerMin).toBe(1000);
    expect(entry(rep, 'a').finish).toMatchObject({
      rawClock: 1_000_000,
      offsetMs: at('07:00:00') - 1_000_000,
      trueTime: at('07:00:00'),
    });
  });

  it('does not let a pending arrival on a foreign-loft timer block the bird', () => {
    const rep = report(ABC, [
      powerOn('B', 10, 0),
      arrival('B', 11, 'a', 777),
      arrival('A', 1, 'a', at('07:00:00')),
    ]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'finished',
      speedMPerMin: 1000,
    });
  });

  it('lets a resident with one bird beat a visitor entering three times (distinct-pair inference)', () => {
    const r = race(
      [
        ['a', 'A'],
        ['b', 'B'],
      ],
      { A: 60000, B: 45500 },
    );
    const rep = report(r, [
      arrival('T-b', 1, 'a', at('06:40:00')),
      arrival('T-b', 2, 'a', at('06:41:00')),
      arrival('T-b', 3, 'a', at('06:42:00')),
      arrival('T-b', 4, 'b', at('06:50:00')),
      arrival('T-a', 1, 'a', at('07:00:00')),
    ]);
    expect(rep.timers).toEqual([
      { timerId: 'T-a', loftId: 'A', tier: 'inferred' },
      { timerId: 'T-b', loftId: 'B', tier: 'inferred' },
    ]);
    expect(toResults(rep)).toEqual([
      { ring: 'a', speed_m_per_min: 1000 },
      { ring: 'b', speed_m_per_min: 910 },
    ]);
  });

  it('is pending when an earlier-seq unknown arrival precedes a known finish on the same timer', () => {
    const rep = report(ABC, [
      powerOn('A', 10, 0),
      arrival('A', 11, 'a', 500),
      powerOn('A', 12, 0),
      arrival('A', 13, 'a', 1_000_000),
      check('A', 14, 2_000_000, at('07:00:00') + 1_000_000),
    ]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'pending_clock_check',
      finish: null,
      speedMPerMin: null,
    });
    expect(toResults(rep)).toEqual([]);
  });

  it('is pending when another eligible timer has an unbounded unknown arrival', () => {
    const r = race([['a', 'A']]);
    const rep = report(r, [
      arrival('X', 1, 'a', at('07:00:00')),
      powerOn('Y', 1, 0),
      arrival('Y', 2, 'a', 500),
    ]);
    expect(rep.timers).toEqual([
      { timerId: 'X', loftId: 'A', tier: 'inferred' },
      { timerId: 'Y', loftId: 'A', tier: 'inferred' },
    ]);
    expect(entry(rep, 'a').status).toBe('pending_clock_check');
    expect(toResults(rep)).toEqual([]);
  });

  it('ignores an unknown arrival bounded before release by a later known time', () => {
    const rep = report(ABC, [
      powerOn('A', 1, 0),
      arrival('A', 2, 'a', 500), // its segment has no check
      powerOn('A', 3, 0),
      check('A', 4, 100, at('04:30:00')), // offset = 04:30 - 100 ms
      arrival('A', 5, 'a', at('05:00:00') - at('04:30:00') + 100),
      arrival('A', 6, 'a', at('07:00:00') - at('04:30:00') + 100),
    ]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'finished',
      speedMPerMin: 1000,
    });
    expect(entry(rep, 'a').finish?.seq).toBe(6);
  });

  it('ignores an unknown arrival bounded after the best finish on another timer', () => {
    const r = race([['a', 'A']]);
    const rep = report(r, [
      arrival('X', 1, 'a', at('07:00:00')),
      check('Y', 1, 12345, at('07:30:00')),
      powerOn('Y', 2, 0),
      arrival('Y', 3, 'a', 500),
    ]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'finished',
      speedMPerMin: 1000,
    });
    expect(entry(rep, 'a').finish?.timerId).toBe('X');
  });

  it('ignores an unknown arrival whose upper bound equals release (not after release)', () => {
    const rep = report(ABC, [
      powerOn('A', 1, 0),
      arrival('A', 2, 'a', 500), // its segment has no check
      powerOn('A', 3, 0),
      check('A', 4, 100, RELEASE), // true_time == release_at: seq 2 happened at or before release
      arrival('A', 5, 'a', at('07:00:00') - RELEASE + 100),
    ]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'finished',
      speedMPerMin: 1000,
    });
    expect(entry(rep, 'a').finish?.seq).toBe(5);
  });

  it('ignores an unknown arrival whose lower bound equals the best finish on another timer', () => {
    const r = race([['a', 'A']]);
    const rep = report(r, [
      arrival('X', 1, 'a', at('07:00:00')),
      check('Y', 1, 12345, at('07:00:00')), // lower bound of Y/3 == best known finish
      powerOn('Y', 2, 0),
      arrival('Y', 3, 'a', 500),
    ]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'finished',
      speedMPerMin: 1000,
    });
    expect(entry(rep, 'a').finish?.timerId).toBe('X');
  });

  it('marks an entry invalid when its speed is not finite and still ranks the rest', () => {
    const r = race(
      [
        ['a', 'A'],
        ['b', 'B'],
      ],
      { A: Number.MAX_VALUE, B: 45500 },
    );
    const rep = report(r, [
      arrival('A', 1, 'a', RELEASE + 1),
      arrival('B', 1, 'b', at('06:50:00')),
    ]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'invalid_entry',
      finish: null,
      speedMPerMin: null,
    });
    expect(toResults(rep)).toEqual([{ ring: 'b', speed_m_per_min: 910 }]);
  });

  it('marks an entry invalid when a huge distance overflows over a normal flight', () => {
    const r = race(
      [
        ['a', 'A'],
        ['b', 'B'],
      ],
      { A: 1.7e308, B: 45500 },
    );
    const rep = report(r, [
      arrival('A', 1, 'a', at('06:30:00')),
      arrival('B', 1, 'b', at('06:50:00')),
    ]);
    expect(entry(rep, 'a').status).toBe('invalid_entry');
    expect(toResults(rep)).toEqual([{ ring: 'b', speed_m_per_min: 910 }]);
  });

  it('orders report entries by ring regardless of stored entry order', () => {
    const r = race([
      ['c', 'C'],
      ['a', 'A'],
      ['b', 'B'],
    ]);
    expect(report(r, []).entries.map((e) => e.ring)).toEqual(['a', 'b', 'c']);
  });

  it('finishes a bird read under its replaced ring and reports the entry ring', () => {
    const r = race([['UA-1', 'A']]);
    const events = [arrival('A', 1, 'UA-9', at('07:00:00'))];
    const rep = report(r, events, [{ oldRing: 'UA-1', newRing: 'UA-9' }]);
    expect(entry(rep, 'UA-1').status).toBe('finished');
    expect(entry(rep, 'UA-1').finish?.ringRead).toBe('UA-9');
    expect(toResults(rep)).toEqual([{ ring: 'UA-1', speed_m_per_min: 1000 }]);
  });

  it('cannot link a replaced ring without the replacement event', () => {
    const r = race([['UA-1', 'A']]);
    const rep = report(r, [arrival('A', 1, 'UA-9', at('07:00:00'))]);
    expect(entry(rep, 'UA-1').status).toBe('not_arrived');
    expect(toResults(rep)).toEqual([]);
  });

  it('marks two entries sharing a bird as ambiguous', () => {
    const r = race([
      ['UA-1', 'A'],
      ['UA-2', 'B'],
      ['c', 'C'],
    ]);
    const rep = report(
      r,
      [
        arrival('A', 1, 'UA-1', at('07:00:00')),
        arrival('B', 1, 'UA-2', at('06:50:00')),
        arrival('C', 1, 'c', at('07:21:00')),
      ],
      [{ oldRing: 'UA-1', newRing: 'UA-2' }],
    );
    expect(entry(rep, 'UA-1')).toMatchObject({
      status: 'ambiguous',
      finish: null,
      speedMPerMin: null,
    });
    expect(entry(rep, 'UA-2')).toMatchObject({
      status: 'ambiguous',
      finish: null,
      speedMPerMin: null,
    });
    expect(toResults(rep)).toEqual([{ ring: 'c', speed_m_per_min: 1234.57 }]);
  });

  it('marks the same ring listed twice as ambiguous', () => {
    const r = race([
      ['a', 'A'],
      ['a', 'B'],
    ]);
    const rep = report(r, [arrival('A', 1, 'a', at('07:00:00'))]);
    expect(rep.entries.map((e) => e.status)).toEqual([
      'ambiguous',
      'ambiguous',
    ]);
    expect(toResults(rep)).toEqual([]);
  });

  it('marks entries with zero, negative or missing distance invalid and ranks the rest', () => {
    const r = race(
      [
        ['z', 'Z'],
        ['n', 'N'],
        ['m', 'M'],
        ['a', 'A'],
      ],
      { Z: 0, N: -5, A: 60000 },
    );
    const rep = report(r, [
      arrival('Z', 1, 'z', at('06:10:00')),
      arrival('N', 1, 'n', at('06:10:00')),
      arrival('M', 1, 'm', at('06:10:00')),
      arrival('A', 1, 'a', at('07:00:00')),
    ]);
    expect(entry(rep, 'z')).toMatchObject({
      status: 'invalid_entry',
      distanceM: 0,
      finish: null,
      speedMPerMin: null,
    });
    expect(entry(rep, 'n')).toMatchObject({
      status: 'invalid_entry',
      distanceM: -5,
      finish: null,
      speedMPerMin: null,
    });
    expect(entry(rep, 'm')).toMatchObject({
      status: 'invalid_entry',
      distanceM: null,
      finish: null,
      speedMPerMin: null,
    });
    expect(toResults(rep)).toEqual([{ ring: 'a', speed_m_per_min: 1000 }]);
  });

  it('does not take a distance from an inherited object key', () => {
    const r = race([['a', 'constructor']], { A: 60000 });
    const rep = report(r, [arrival('constructor', 1, 'a', at('07:00:00'))]);
    expect(entry(rep, 'a')).toMatchObject({
      status: 'invalid_entry',
      distanceM: null,
    });
  });

  it('sorts equal speeds by ring ascending', () => {
    const r = race(
      [
        ['b-ring', 'A'],
        ['a-ring', 'D'],
      ],
      { A: 60000, D: 60000 },
    );
    const rep = report(r, [
      arrival('A', 1, 'b-ring', at('07:00:00')),
      arrival('D', 1, 'a-ring', at('07:00:00')),
    ]);
    expect(toResults(rep)).toEqual([
      { ring: 'a-ring', speed_m_per_min: 1000 },
      { ring: 'b-ring', speed_m_per_min: 1000 },
    ]);
  });

  it('sorts by exact speed when rounded speeds are equal, rounding only for output', () => {
    // b-ring: 60000 m / 3_599_999 ms = 1000.00028 m/min; c-ring: 60000.12 m / 60 min = 1000.002; a-ring: exactly 1000
    const r = race(
      [
        ['a-ring', 'A'],
        ['b-ring', 'B'],
        ['c-ring', 'C'],
      ],
      { A: 60000, B: 60000, C: 60000.12 },
    );
    const rep = report(r, [
      arrival('A', 1, 'a-ring', at('07:00:00')),
      arrival('B', 1, 'b-ring', at('07:00:00') - 1),
      arrival('C', 1, 'c-ring', at('07:00:00')),
    ]);
    expect(toResults(rep)).toEqual([
      { ring: 'c-ring', speed_m_per_min: 1000 },
      { ring: 'b-ring', speed_m_per_min: 1000 },
      { ring: 'a-ring', speed_m_per_min: 1000 },
    ]);
  });

  it('treats speeds equal to 15 significant digits as a tie and orders them by ring', () => {
    // a: 279328.92 m / 156 min = 1790.57 exactly; b: 256051.51 m / 143 min = 1790.57 exactly.
    // In floating point the two quotients differ in the last bits; that noise must not decide the order.
    const r = race(
      [
        ['a', 'A'],
        ['b', 'B'],
      ],
      { A: 279328.92, B: 256051.51 },
    );
    const rep = report(r, [
      arrival('A', 1, 'a', RELEASE + 156 * 60000),
      arrival('B', 1, 'b', RELEASE + 143 * 60000),
    ]);
    expect(toResults(rep)).toEqual([
      { ring: 'a', speed_m_per_min: 1790.57 },
      { ring: 'b', speed_m_per_min: 1790.57 },
    ]);
  });

  it('takes the earliest finish across eligible timers, ties by timer id', () => {
    const r = race([['a', 'A']]);
    const rep = report(r, [
      arrival('Y', 1, 'a', at('07:00:00')),
      arrival('X', 1, 'a', at('07:00:00')),
      arrival('W', 1, 'a', at('07:30:00')),
    ]);
    expect(entry(rep, 'a').finish).toMatchObject({
      timerId: 'X',
      loftTier: 'inferred',
    });
    expect(entry(rep, 'a').speedMPerMin).toBe(1000);
  });

  it('is independent of event order and duplication, and does not mutate inputs', () => {
    const r0 = race(
      [
        ['a', 'A'],
        ['b', 'B'],
      ],
      { A: 60000, B: 45500 },
      'R0',
    );
    const r1 = race([
      ['a', 'A'],
      ['b', 'B'],
      ['UA-1', 'C'],
    ]);
    const events = [
      arrival('T-a', 1, 'a', at('07:00:00'), 'R0'),
      arrival('T-b', 1, 'b', at('06:50:00'), 'R0'),
      arrival('T-b', 2, 'a', at('06:40:00')),
      arrival('T-b', 3, 'b', at('06:50:00')),
      arrival('T-a', 2, 'a', at('05:00:00')),
      powerOn('T-a', 3, 0),
      arrival('T-a', 4, 'a', 1_000_000),
      check('T-a', 5, 2_000_000, at('07:00:00') + 1_000_000),
      arrival('C', 1, 'UA-9', at('07:21:00')),
    ];
    const reps = [{ oldRing: 'UA-9', newRing: 'UA-1' }];
    const input = {
      race: r1,
      allRaces: [r0, r1],
      timerEvents: events,
      ringReplacements: reps,
    };
    const copy = structuredClone(input);
    const base = computeRaceReport(input, TOLERANCE);
    const shuffled = computeRaceReport(
      {
        race: r1,
        allRaces: [r1, r0, r1],
        timerEvents: [...events].reverse().concat(events),
        ringReplacements: [...reps, ...reps],
      },
      TOLERANCE,
    );
    expect(shuffled).toEqual(base);
    expect(input).toEqual(copy);
    expect(toResults(base)).toEqual([
      { ring: 'UA-1', speed_m_per_min: 1234.57 },
      { ring: 'a', speed_m_per_min: 1000 },
      { ring: 'b', speed_m_per_min: 910 },
    ]);
  });

  it('marks finishes recorded by a suspicious timer without changing results (spec §7)', () => {
    const honest = [
      arrival('A', 1, 'a', at('07:00:00')),
      arrival('B', 1, 'b', at('06:50:00')),
      arrival('C', 1, 'c', at('07:21:00')),
    ];
    // Timer A: a segment-0 clock_check 10 min off (and in another race's time frame) -> suspicious.
    const tampered = [...honest, check('A', 2, at('08:10:00'), at('08:00:00'))];
    const base = report(ABC, honest);
    const rep = report(ABC, tampered);
    expect(toResults(rep)).toEqual(toResults(base));
    expect(entry(rep, 'a').finish).toMatchObject({
      timerId: 'A',
      timerSuspicious: true,
    });
    expect(entry(rep, 'b').finish).toMatchObject({
      timerId: 'B',
      timerSuspicious: false,
    });
    expect(entry(rep, 'c').finish).toMatchObject({
      timerId: 'C',
      timerSuspicious: false,
    });
    // The tolerance is passed in: a wider one makes the same timer ok.
    const wide = computeRaceReport(
      {
        race: ABC,
        allRaces: [ABC],
        timerEvents: tampered,
        ringReplacements: [],
      },
      600000,
    );
    expect(entry(wide, 'a').finish).toMatchObject({
      timerId: 'A',
      timerSuspicious: false,
    });
  });
});
