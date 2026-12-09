import type { RawEvent } from '../protocol/normalize.js';
import { deliver } from './chaos.js';
import { createRng, generateRace } from './model.js';

const RELEASE = Date.UTC(2026, 5, 1, 6, 0, 0);
const RUN = Date.UTC(2026, 5, 1).toString(36);

function sample(seed: number): RawEvent[] {
  return generateRace(createRng(seed), RUN, 1, RELEASE).events;
}

const key = (e: RawEvent): string => JSON.stringify(e);

describe('deliver', () => {
  it('delivers every input event at least once, and nothing else', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const events = sample(seed);
      const out = deliver(events, createRng(seed), { respellRate: 0 }).flat();
      const sent = new Set(out.map(key));
      for (const e of events) expect(sent.has(key(e))).toBe(true);
      const known = new Set(events.map(key));
      for (const e of out) expect(known.has(key(e))).toBe(true);
    }
  });

  it('is deterministic for the same seed', () => {
    const events = sample(4);
    expect(deliver(events, createRng(9))).toEqual(
      deliver(events, createRng(9)),
    );
  });

  it('duplicates roughly 15 % of events', () => {
    let inputs = 0;
    let extra = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const events = sample(seed);
      inputs += events.length;
      extra += deliver(events, createRng(seed)).flat().length - events.length;
    }
    expect(extra / inputs).toBeGreaterThan(0.1);
    expect(extra / inputs).toBeLessThan(0.2);
  });

  it('sends the race event first when punctual and after some arrivals when late', () => {
    const events = sample(5);
    const punctual = deliver(events, createRng(1), { raceLate: false });
    expect(punctual[0][0].type).toBe('race');
    const late = deliver(events, createRng(1), {
      raceLate: true,
      duplicateRate: 0,
    }).flat();
    const raceAt = late.findIndex((e) => e.type === 'race');
    const firstArrival = late.findIndex((e) => e.type === 'arrival');
    expect(firstArrival).toBeGreaterThanOrEqual(0);
    expect(raceAt).toBeGreaterThan(firstArrival);
  });

  it('keeps one timer silent and then bursts all of its events at the end', () => {
    const events = sample(6);
    const batches = deliver(events, createRng(2), { duplicateRate: 0 });
    const last = batches[batches.length - 1];
    const timers = new Set(last.map((e) => e.timer_id));
    expect(timers.size).toBe(1);
    const silent = [...timers][0];
    expect(typeof silent).toBe('string');
    const earlier = batches.slice(0, -1).flat();
    expect(earlier.some((e) => e.timer_id === silent)).toBe(false);
    expect(last).toHaveLength(
      events.filter((e) => e.timer_id === silent).length,
    );
  });
});

describe('deliver duplicates in equivalent spellings', () => {
  it('re-spells some duplicates (+00:00 / .000Z) that still denote the same instants', () => {
    let respelled = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const events = sample(seed);
      const byKey = new Map(events.map((e) => [key(e), e]));
      const out = deliver(events, createRng(seed)).flat();
      for (const e of out) {
        if (byKey.has(key(e))) continue;
        respelled++;
        const original = events.find(
          (o) =>
            o.type === e.type &&
            o.seq === e.seq &&
            o.timer_id === e.timer_id &&
            o.race_id === e.race_id,
        )!;
        expect(original).toBeDefined();
        for (const f of ['clock', 'true_time', 'release_at']) {
          if (original[f] === undefined) continue;
          expect(e[f]).not.toBe(original[f]);
          expect(String(e[f])).toMatch(/(\+00:00|\.000Z)$/);
          expect(Date.parse(String(e[f]))).toBe(
            Date.parse(String(original[f])),
          );
        }
        const strip = (x: RawEvent) => ({
          ...x,
          clock: 0,
          true_time: 0,
          release_at: 0,
        });
        expect(strip(e)).toEqual(strip(original));
      }
    }
    expect(respelled).toBeGreaterThan(0);
  });
});
