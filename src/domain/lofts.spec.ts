import { describe, expect, it } from 'vitest';
import { inferTimerLofts, timerLoftFor, uniqueArrivals } from './lofts.js';
import { buildRingIndex } from './rings.js';
import type { RaceDef, TimerEvent } from './types.js';

type Arrival = Extract<TimerEvent, { type: 'arrival' }>;

const race = (
  raceId: string,
  entries: [string, string][],
  distancesM: Record<string, number> = {},
): RaceDef => ({
  raceId,
  releaseAt: 0,
  entries: entries.map(([ring, loftId]) => ({ ring, loftId })),
  distancesM,
});
const arr = (
  timerId: string,
  seq: number,
  raceId: string | null,
  ring: string,
): Arrival => ({
  type: 'arrival',
  timerId,
  seq,
  raceId,
  ring,
  clock: 1000 + seq,
});

const R1 = race('R1', [
  ['a1', 'A'],
  ['b1', 'B'],
]);
const R2 = race('R2', [
  ['a2', 'A'],
  ['b1', 'B'],
]);
const noReps = buildRingIndex([]);

describe('inferTimerLofts', () => {
  it('gives a timer with only race-less arrivals a key but no loft; race-less arrivals never count', () => {
    const out = inferTimerLofts(
      [R1],
      [
        arr('T0', 1, null, 'b1'),
        arr('T1', 1, 'R1', 'a1'),
        arr('T1', 2, null, 'b1'),
        arr('T1', 3, null, 'b1'),
      ],
      noReps,
    );
    expect(out).toEqual(
      new Map([
        ['T0', null],
        ['T1', 'A'],
      ]),
    );
  });

  it('picks the unique most frequent loft across all races', () => {
    const m = inferTimerLofts(
      [R1, R2],
      [
        arr('T', 1, 'R1', 'a1'),
        arr('T', 2, 'R2', 'a2'),
        arr('T', 3, 'R1', 'b1'),
      ],
      noReps,
    );
    expect(m.get('T')).toBe('A');
  });

  it('returns null on a tie', () => {
    const m = inferTimerLofts(
      [R1],
      [arr('T', 1, 'R1', 'a1'), arr('T', 2, 'R1', 'b1')],
      noReps,
    );
    expect(m.get('T')).toBeNull();
  });

  it('returns null when the only arrival is a ring not entered anywhere', () => {
    const m = inferTimerLofts([R1, R2], [arr('T', 1, 'R1', 'zz')], noReps);
    expect(m.has('T')).toBe(true);
    expect(m.get('T')).toBeNull();
  });

  it('ignores arrivals tagged with an unknown race or a ring of another race', () => {
    const m = inferTimerLofts(
      [R1],
      [
        arr('T', 1, 'R9', 'a1'),
        arr('T', 2, 'R1', 'a2'), // a2 is entered only in R2
      ],
      noReps,
    );
    expect(m.get('T')).toBeNull();
  });

  it('counts pre-release arrivals too and resolves rings through replacements', () => {
    const rings = buildRingIndex([{ oldRing: 'a1', newRing: 'a1-new' }]);
    const m = inferTimerLofts([R1], [arr('T', 1, 'R1', 'a1-new')], rings);
    expect(m.get('T')).toBe('A');
  });

  it('skips birds that match more than one entry of the race', () => {
    const amb = race('R', [
      ['x', 'A'],
      ['y', 'B'],
      ['b', 'B'],
    ]);
    const rings = buildRingIndex([{ oldRing: 'x', newRing: 'y' }]);
    const m = inferTimerLofts(
      [amb],
      [arr('T', 1, 'R', 'x'), arr('T', 2, 'R', 'b')],
      rings,
    );
    expect(m.get('T')).toBe('B');
  });

  it('counts distinct (race, bird) pairs, not arrivals, and breaks ties by claimed lofts', () => {
    const r = race('R1', [
      ['a', 'A'],
      ['b', 'B'],
    ]);
    const m = inferTimerLofts(
      [r],
      [
        arr('T-b', 1, 'R1', 'a'),
        arr('T-b', 2, 'R1', 'a'),
        arr('T-b', 3, 'R1', 'a'),
        arr('T-b', 4, 'R1', 'b'),
        arr('T-a', 1, 'R1', 'a'),
      ],
      noReps,
    );
    // T-b: A=1 pair, B=1 pair -> tie; A is T-a's unique max -> B remains
    expect(Object.fromEntries(m)).toEqual({ 'T-a': 'A', 'T-b': 'B' });
  });

  it('counts the same bird in two races as two pairs', () => {
    const m = inferTimerLofts(
      [R1, R2],
      [
        arr('T', 1, 'R1', 'b1'),
        arr('T', 2, 'R2', 'b1'),
        arr('T', 3, 'R1', 'a1'),
      ],
      noReps,
    );
    expect(m.get('T')).toBe('B');
  });

  it('stays null when the tie-break leaves zero or several lofts', () => {
    const r = race('R', [
      ['a', 'A'],
      ['b', 'B'],
      ['c', 'C'],
    ]);
    const none = inferTimerLofts(
      [r],
      [
        arr('T', 1, 'R', 'a'),
        arr('T', 2, 'R', 'b'),
        arr('U', 1, 'R', 'a'),
        arr('V', 1, 'R', 'b'),
      ],
      noReps,
    );
    expect(none.get('T')).toBeNull();
    const several = inferTimerLofts(
      [r],
      [
        arr('T', 1, 'R', 'a'),
        arr('T', 2, 'R', 'b'),
        arr('T', 3, 'R', 'c'),
        arr('U', 1, 'R', 'a'),
      ],
      noReps,
    );
    expect(several.get('T')).toBeNull();
  });

  it('does not chain tie-breaks (single pass)', () => {
    const r = race('R', [
      ['a', 'A'],
      ['b', 'B'],
      ['c', 'C'],
    ]);
    // U ties A/B (unresolved in pass 1); T ties B/C. Only pass-1 unique maxima count as claimed.
    const m = inferTimerLofts(
      [r],
      [
        arr('U', 1, 'R', 'a'),
        arr('U', 2, 'R', 'b'),
        arr('T', 1, 'R', 'b'),
        arr('T', 2, 'R', 'c'),
        arr('W', 1, 'R', 'a'),
      ],
      noReps,
    );
    expect(m.get('U')).toBe('B');
    expect(m.get('T')).toBeNull();
  });

  it('counts a duplicated (timerId, seq) arrival once', () => {
    const a = arr('T', 1, 'R1', 'a1');
    const m = inferTimerLofts([R1], [a, a, arr('T', 2, 'R1', 'b1')], noReps);
    expect(m.get('T')).toBeNull();
  });

  it('is independent of input order and does not mutate inputs', () => {
    const arrivals = [
      arr('T', 1, 'R1', 'a1'),
      arr('T', 2, 'R2', 'a2'),
      arr('T', 3, 'R1', 'b1'),
      arr('U', 1, 'R1', 'b1'),
    ];
    const races = [R1, R2];
    const copy = structuredClone({ arrivals, races });
    const m1 = inferTimerLofts(races, arrivals, noReps);
    const m2 = inferTimerLofts(
      [...races].reverse(),
      [...arrivals].reverse(),
      noReps,
    );
    expect(Object.fromEntries(m1)).toEqual({ T: 'A', U: 'B' });
    expect(Object.fromEntries(m2)).toEqual(Object.fromEntries(m1));
    expect({ arrivals, races }).toEqual(copy);
  });
});

describe('timerLoftFor', () => {
  const r = race('R', [], { A: 100, B: 200 });

  it('is explicit when the timer id is a distances_m key', () => {
    expect(timerLoftFor('A', r, new Map([['A', 'B']]))).toEqual({
      loftId: 'A',
      tier: 'explicit',
    });
  });

  it('is inferred otherwise when inference has a value', () => {
    expect(timerLoftFor('T-1', r, new Map([['T-1', 'B']]))).toEqual({
      loftId: 'B',
      tier: 'inferred',
    });
  });

  it('is unknown when inference is null or missing', () => {
    expect(timerLoftFor('T-1', r, new Map([['T-1', null]]))).toEqual({
      loftId: null,
      tier: 'unknown',
    });
    expect(timerLoftFor('T-2', r, new Map())).toEqual({
      loftId: null,
      tier: 'unknown',
    });
  });

  it('does not treat inherited object keys as explicit', () => {
    expect(timerLoftFor('constructor', r, new Map())).toEqual({
      loftId: null,
      tier: 'unknown',
    });
    expect(timerLoftFor('toString', r, new Map())).toEqual({
      loftId: null,
      tier: 'unknown',
    });
  });
});

describe('uniqueArrivals', () => {
  it('keeps one arrival per (timer, seq); a race-less one sorts first, whatever the input order', () => {
    const a = arr('T1', 1, null, 'x');
    const b = arr('T1', 1, 'R1', 'x');
    expect(uniqueArrivals([a, b])).toEqual([a]);
    expect(uniqueArrivals([b, a])).toEqual([a]);
  });
});
