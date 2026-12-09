import { describe, expect, it } from 'vitest';
import { buildTimerClocks } from './clock.js';
import type { TimerEvent } from './types.js';

const t = (iso: string) => Date.parse(iso);
const arrival = (timerId: string, seq: number, clock: number): TimerEvent => ({
  type: 'arrival',
  timerId,
  seq,
  raceId: 'R',
  ring: 'A',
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

describe('buildTimerClocks', () => {
  it('uses identity before any power_on', () => {
    const c = buildTimerClocks([arrival('T', 1, 5)]).get('T')!;
    expect(c.segmentOf(5)).toBe(0);
    expect(c.offsetFor(5)).toBe(0);
    expect(c.trueTime(5, 1234)).toBe(1234);
  });

  it('corrects via the check in the same segment, in any input order', () => {
    const events = [
      powerOn('T', 10, t('2000-01-01T00:00Z')),
      arrival('T', 11, t('2000-01-01T00:30Z')),
      check('T', 12, t('2000-01-01T01:00Z'), t('2026-06-01T07:30Z')),
    ];
    for (const evs of [events, [...events].reverse()]) {
      const c = buildTimerClocks(evs).get('T')!;
      expect(c.segmentOf(11)).toBe(1);
      expect(c.segmentOf(9)).toBe(0);
      expect(c.segmentOf(10)).toBe(1);
      expect(c.trueTime(11, t('2000-01-01T00:30Z'))).toBe(
        t('2026-06-01T07:00Z'),
      );
    }
  });

  it('returns null when the segment has no check', () => {
    const c = buildTimerClocks([
      powerOn('T', 10, 0),
      arrival('T', 11, 100),
    ]).get('T')!;
    expect(c.offsetFor(11)).toBeNull();
    expect(c.trueTime(11, 100)).toBeNull();
  });

  it('prefers the nearest earlier check, falls back to the next later one', () => {
    const c = buildTimerClocks([
      powerOn('T', 1, 0),
      check('T', 2, 100, 1100), // offset 1000
      arrival('T', 3, 200),
      check('T', 4, 300, 1500), // offset 1200
      arrival('T', 5, 400),
    ]).get('T')!;
    expect(c.offsetFor(3)).toBe(1000);
    expect(c.offsetFor(5)).toBe(1200);
    const early = buildTimerClocks([
      powerOn('T', 1, 0),
      arrival('T', 2, 10),
      check('T', 3, 100, 1100),
      check('T', 4, 200, 1300),
    ]).get('T')!;
    expect(early.offsetFor(2)).toBe(1000);
  });

  it('uses only its own check for each segment after two outages', () => {
    const c = buildTimerClocks([
      powerOn('T', 10, 0),
      check('T', 11, 100, 1100), // seg1 offset 1000
      powerOn('T', 20, 0),
      arrival('T', 21, 50),
      check('T', 22, 100, 5100), // seg2 offset 5000
    ]).get('T')!;
    expect(c.segmentOf(21)).toBe(2);
    expect(c.trueTime(21, 50)).toBe(5050);
    expect(c.trueTime(15, 50)).toBe(1050);
  });

  it('does not let segment-2 fall back to a segment-1 check', () => {
    const c = buildTimerClocks([
      powerOn('T', 10, 0),
      check('T', 11, 100, 1100),
      powerOn('T', 20, 0),
      arrival('T', 21, 50),
    ]).get('T')!;
    expect(c.offsetFor(21)).toBeNull();
  });

  it('ignores segment-0 checks for offsets', () => {
    const c = buildTimerClocks([
      check('T', 1, 100, 999_999),
      arrival('T', 2, 200),
    ]).get('T')!;
    expect(c.offsetFor(2)).toBe(0);
    expect(c.trueTime(2, 200)).toBe(200);
  });

  it('separates timers and does not mutate input', () => {
    const events = [
      check('B', 3, 100, 1100),
      powerOn('B', 1, 0),
      powerOn('A', 1, 0),
      check('A', 2, 100, 2100),
    ];
    const copy = structuredClone(events);
    const m = buildTimerClocks(events);
    expect([...m.keys()].sort()).toEqual(['A', 'B']);
    expect(m.get('A')!.offsetFor(5)).toBe(2000);
    expect(m.get('B')!.offsetFor(5)).toBe(1000);
    expect(events).toEqual(copy);
  });

  it('counts a duplicated power_on seq as one segment', () => {
    const c = buildTimerClocks([
      powerOn('T', 10, 0),
      powerOn('T', 10, 0),
      check('T', 11, 100, 1100),
    ]).get('T')!;
    expect(c.segmentOf(11)).toBe(1);
    expect(c.offsetFor(11)).toBe(1000);
  });

  it('puts a clock_check with the same seq as a power_on into the new segment', () => {
    const c = buildTimerClocks([
      check('T', 5, 100, 9100),
      powerOn('T', 5, 0),
    ]).get('T')!;
    expect(c.segmentOf(5)).toBe(1);
    expect(c.offsetFor(6)).toBe(9000);
    expect(c.offsetFor(4)).toBe(0);
  });

  it('handles out-of-order power_ons and seqs below the first one', () => {
    const c = buildTimerClocks([
      powerOn('T', 30, 0),
      powerOn('T', 10, 0),
      arrival('T', 3, 7),
    ]).get('T')!;
    expect(c.segmentOf(3)).toBe(0);
    expect(c.segmentOf(10)).toBe(1);
    expect(c.segmentOf(29)).toBe(1);
    expect(c.segmentOf(30)).toBe(2);
    expect(c.trueTime(3, 7)).toBe(7);
  });
});
