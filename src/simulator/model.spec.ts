import type { RawEvent } from '../protocol/normalize.js';
import {
  CLOCK_EPOCH,
  LOFTS,
  OUTAGE_POOL,
  TAMPER_POOL,
  TAMPER_SHIFT_MS,
  createRng,
  generateRace,
  type GeneratedRace,
} from './model.js';
import {
  buildExpected,
  exactSpeed2,
  roundHalfUp2,
  type ExpectedResult,
} from './oracle.js';

const RELEASE = Date.UTC(2026, 5, 1, 6, 0, 0);
const DAY = 86_400_000;
const RUN_A = Date.UTC(2026, 5, 1, 0, 0, 0).toString(36);
const RUN_B = Date.UTC(2026, 5, 1, 1, 0, 0).toString(36);

/** A season of consecutive races from one seeded rng (timers are shared across races). */
function season(
  seed: number,
  runId: string,
  races: number,
  firstRelease = RELEASE,
): GeneratedRace[] {
  const rng = createRng(seed);
  return Array.from({ length: races }, (_, i) =>
    generateRace(rng, runId, i + 1, firstRelease + i * DAY),
  );
}

const ms = (s: unknown): number => Date.parse(String(s));

/**
 * Independent replay of the brief's rules over the whole event history (no src/domain import):
 * per timer, segments split by power_on in seq order; segment 0 has offset 0; other segments use the
 * nearest clock_check of the segment (preceding preferred). Timer id = loft id. Rings are linked by
 * ring_replaced. Finish = first arrival in the entry's own loft strictly after release.
 */
function replay(events: readonly RawEvent[]): Map<string, ExpectedResult[]> {
  const corrected = new Map<string, number | undefined>(); // `${timer}#${seq}` -> true time
  const byTimer = new Map<string, RawEvent[]>();
  for (const e of events) {
    if (typeof e.timer_id !== 'string') continue;
    const list = byTimer.get(e.timer_id) ?? [];
    if (!list.some((x) => x.seq === e.seq)) list.push(e);
    byTimer.set(e.timer_id, list);
  }
  for (const [timer, list] of byTimer) {
    list.sort((a, b) => Number(a.seq) - Number(b.seq));
    let segment = 0;
    const seg = list.map((e) => (e.type === 'power_on' ? ++segment : segment));
    list.forEach((e, i) => {
      if (e.type !== 'arrival') return;
      let offset: number | undefined = seg[i] === 0 ? 0 : undefined;
      if (offset === undefined) {
        const check =
          list
            .slice(0, i)
            .reverse()
            .find(
              (c, k) => c.type === 'clock_check' && seg[i - 1 - k] === seg[i],
            ) ??
          list
            .slice(i + 1)
            .find(
              (c, k) => c.type === 'clock_check' && seg[i + 1 + k] === seg[i],
            );
        if (check) offset = ms(check.true_time) - ms(check.clock);
      }
      corrected.set(
        `${timer}#${String(e.seq)}`,
        offset === undefined ? undefined : ms(e.clock) + offset,
      );
    });
  }

  const parent = new Map<string, string>();
  const find = (r: string): string => {
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const e of events) {
    if (e.type === 'ring_replaced')
      parent.set(find(String(e.old_ring)), find(String(e.new_ring)));
  }

  const results = new Map<string, ExpectedResult[]>();
  for (const race of events.filter((e) => e.type === 'race')) {
    const releaseAt = ms(race.release_at);
    const distances = race.distances_m as Record<string, number>;
    const finishes = (
      race.entries as { ring: string; loft_id: string }[]
    ).flatMap((entry) => {
      const times = events
        .filter(
          (a) =>
            a.type === 'arrival' &&
            a.race_id === race.race_id &&
            a.timer_id === entry.loft_id &&
            find(String(a.ring)) === find(entry.ring),
        )
        .map((a) => corrected.get(`${String(a.timer_id)}#${String(a.seq)}`))
        .filter((t): t is number => t !== undefined && t > releaseAt);
      if (times.length === 0) return [];
      return [
        {
          ring: entry.ring,
          distanceM: distances[entry.loft_id],
          flightMs: Math.min(...times) - releaseAt,
        },
      ];
    });
    results.set(String(race.race_id), buildExpected(finishes));
  }
  return results;
}

describe('generateRace', () => {
  it('is deterministic for the same seed', () => {
    expect(season(7, RUN_A, 3)).toEqual(season(7, RUN_A, 3));
    expect(season(7, RUN_A, 1)[0].events).not.toEqual(
      season(8, RUN_A, 1)[0].events,
    );
  });

  it('namespaces every timer and loft id with sim- so it never collides with a grader id', () => {
    expect([...LOFTS]).toEqual([
      'sim-loft-01',
      'sim-loft-02',
      'sim-loft-03',
      'sim-loft-04',
      'sim-loft-05',
      'sim-loft-06',
    ]);
    for (const race of season(5, RUN_A, 5)) {
      for (const e of race.events) {
        if (typeof e.timer_id === 'string') {
          expect(e.timer_id.startsWith('sim-')).toBe(true);
        }
      }
      const entries = race.events[0].entries as { loft_id: string }[];
      for (const e of entries) expect(e.loft_id.startsWith('sim-')).toBe(true);
    }
  });

  it('has 6 lofts (timer ids = loft ids), whole-metre distances of 40–250 km, 3–5 birds each', () => {
    for (const race of season(3, RUN_A, 10)) {
      const ev = race.events[0];
      expect(ev.type).toBe('race');
      const distances = ev.distances_m as Record<string, number>;
      expect(Object.keys(distances)).toEqual([...LOFTS]);
      for (const d of Object.values(distances)) {
        expect(Number.isInteger(d)).toBe(true);
        expect(d).toBeGreaterThanOrEqual(40_000);
        expect(d).toBeLessThanOrEqual(250_000);
      }
      const entries = ev.entries as { ring: string; loft_id: string }[];
      for (const loft of LOFTS) {
        const n = entries.filter((e) => e.loft_id === loft).length;
        expect(n).toBeGreaterThanOrEqual(3);
        expect(n).toBeLessThanOrEqual(5);
      }
      expect(new Set(entries.map((e) => e.ring)).size).toBe(entries.length);
      const timers = new Set(
        race.events.map((e) => e.timer_id).filter(Boolean),
      );
      for (const t of timers) expect(LOFTS).toContain(t);
    }
  });

  it('expects every entered, non-lost bird except the never-reported one, the late-reported one under its entry ring', () => {
    for (const race of season(11, RUN_A, 20)) {
      const entries = race.events[0].entries as { ring: string }[];
      const expectedRings = race.expected.map((r) => r.ring).sort();
      const wanted = entries
        .map((e) => e.ring)
        .filter(
          (r) =>
            !race.truth.lostRings.includes(r) &&
            r !== race.truth.neverReported.oldRing,
        )
        .sort();
      expect(expectedRings).toEqual(wanted);
      expect(expectedRings).toContain(race.truth.lateReplaced.oldRing);
      expect(expectedRings).not.toContain(race.truth.neverReported.oldRing);
      // the late ring_replaced is sent after every arrival
      const last = race.events[race.events.length - 1];
      expect(last).toEqual({
        type: 'ring_replaced',
        old_ring: race.truth.lateReplaced.oldRing,
        new_ring: race.truth.lateReplaced.newRing,
      });
      // the never-reported bird's arrivals carry the new ring, and nothing links it
      expect(
        race.events.some((e) => e.ring === race.truth.neverReported.newRing),
      ).toBe(true);
      expect(JSON.stringify(race.events)).not.toContain(
        `"old_ring":"${race.truth.neverReported.oldRing}"`,
      );
    }
  });

  it('timer seqs strictly increase per timer in true-time order, also across races and runs', () => {
    const runA = season(5, RUN_A, 5);
    const runB = season(5, RUN_B, 5);
    const all = [...runA, ...runB].flatMap((r) => r.events);
    for (const loft of LOFTS) {
      const mine = all.filter((e) => e.timer_id === loft);
      const seqs = mine.map((e) => Number(e.seq));
      for (let i = 1; i < seqs.length; i++)
        expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
      const arrivalSeqs = mine
        .filter((e) => e.type === 'arrival')
        .map((e) => Number(e.seq));
      for (let i = 1; i < arrivalSeqs.length; i++)
        expect(arrivalSeqs[i]).toBeGreaterThan(arrivalSeqs[i - 1]);
    }
    for (const run of [runA, runB]) {
      const trueTimes = Object.assign(
        {},
        ...run.map((r) => r.truth.trueTimes),
      ) as Record<string, number>;
      for (const loft of LOFTS) {
        const times = run
          .flatMap((r) => r.events)
          .filter((e) => e.timer_id === loft)
          .map((e) => trueTimes[`${loft}#${String(e.seq)}`]);
        for (let i = 1; i < times.length; i++)
          expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
      }
    }
  });

  it('events imply exactly the expected results when replayed over a whole season (two runs)', () => {
    const races = [
      ...season(42, RUN_A, 8),
      ...season(42, RUN_B, 8, RELEASE + 8 * DAY),
    ];
    const replayed = replay(races.flatMap((r) => r.events));
    for (const race of races) {
      expect(race.expected.length).toBeGreaterThan(0);
      expect(replayed.get(race.raceId)).toEqual(race.expected);
    }
  });

  it('contains every quirk of the brief in each race', () => {
    for (const race of season(13, RUN_A, 10)) {
      const { releaseAt, outageTimer, tamperTimer, foreignVisit } = race.truth;
      const entries = race.events[0].entries as { ring: string }[];
      const entered = new Set(entries.map((e) => e.ring));
      const arrivals = race.events.filter((e) => e.type === 'arrival');
      const t = (e: RawEvent): number =>
        race.truth.trueTimes[`${String(e.timer_id)}#${String(e.seq)}`];
      // arrivals before release
      expect(arrivals.some((a) => t(a) <= releaseAt)).toBe(true);
      // repeated entries of the same bird after release
      const after = arrivals
        .filter((a) => t(a) > releaseAt)
        .map((a) => `${String(a.timer_id)}|${String(a.ring)}`);
      expect(new Set(after).size).toBeLessThan(after.length);
      // home birds that were not entered
      expect(
        arrivals.some(
          (a) =>
            !entered.has(String(a.ring)) && String(a.ring).startsWith('NE-'),
        ),
      ).toBe(true);
      // foreign visit precedes the home finish
      const visit = arrivals.find(
        (a) =>
          a.ring === foreignVisit.ring &&
          a.timer_id === foreignVisit.visitedLoft,
      )!;
      const home = arrivals.find(
        (a) =>
          a.ring === foreignVisit.ring &&
          a.timer_id === foreignVisit.homeLoft &&
          t(a) > releaseAt,
      )!;
      expect(t(visit)).toBeGreaterThan(releaseAt);
      expect(t(visit)).toBeLessThan(t(home));
      // mid-race outage: a power_on after release with a reset clock, and a later clock_check
      const outage = race.events.filter((e) => e.timer_id === outageTimer);
      const midPowerOn = outage.find(
        (e) => e.type === 'power_on' && t(e) > releaseAt,
      )!;
      expect(ms(midPowerOn.clock)).toBeLessThan(CLOCK_EPOCH + 2 * 60_000);
      expect(ms(midPowerOn.clock)).toBeGreaterThanOrEqual(CLOCK_EPOCH);
      const check = outage.find(
        (e) =>
          e.type === 'clock_check' && Number(e.seq) > Number(midPowerOn.seq),
      )!;
      const lastArrival = outage.filter((e) => e.type === 'arrival').at(-1)!;
      expect(Number(check.seq)).toBeGreaterThan(Number(lastArrival.seq));
      expect(OUTAGE_POOL).toContain(outageTimer);
      expect(TAMPER_POOL).toContain(tamperTimer);
    }
  });

  it('a tampered timer never changes expected: it never loses power and its +7 min check comes after its arrivals', () => {
    const races = season(99, RUN_A, 12);
    const all = races.flatMap((r) => r.events);
    for (const timer of TAMPER_POOL) {
      expect(
        all.some((e) => e.timer_id === timer && e.type === 'power_on'),
      ).toBe(false);
    }
    for (const race of races) {
      const tampered = race.events.filter(
        (e) => e.timer_id === race.truth.tamperTimer,
      );
      const check = tampered.at(-1)!;
      expect(check.type).toBe('clock_check');
      expect(ms(check.clock) - ms(check.true_time)).toBe(TAMPER_SHIFT_MS);
      expect(tampered.filter((e) => e.type === 'clock_check')).toHaveLength(1);
    }
    const withTamper = replay(all);
    const tamperChecks = new Set(
      races.map((r) =>
        r.events.filter((e) => e.timer_id === r.truth.tamperTimer).at(-1),
      ),
    );
    const withoutTamper = replay(all.filter((e) => !tamperChecks.has(e)));
    for (const race of races) {
      expect(withTamper.get(race.raceId)).toEqual(race.expected);
      expect(withoutTamper.get(race.raceId)).toEqual(race.expected);
    }
  });

  it('expected is sorted by exact speed with distinct rounded speeds', () => {
    for (const race of season(21, RUN_A, 20)) {
      const speeds = race.expected.map((r) => r.speed_m_per_min);
      expect(new Set(speeds).size).toBe(speeds.length);
      for (let i = 1; i < speeds.length; i++)
        expect(speeds[i]).toBeLessThan(speeds[i - 1]);
      for (const s of speeds) {
        expect(s).toBeGreaterThanOrEqual(800);
        expect(s).toBeLessThanOrEqual(1500);
      }
    }
  });
});

describe('oracle rounding', () => {
  it('rounds half up on decimal edge cases', () => {
    expect(roundHalfUp2(1000.005)).toBe(1000.01);
    expect(roundHalfUp2(1.005)).toBe(1.01);
    expect(roundHalfUp2(2.675)).toBe(2.68);
    expect(roundHalfUp2(0.125)).toBe(0.13);
    expect(roundHalfUp2(1234.564999)).toBe(1234.56);
    expect(roundHalfUp2(1200)).toBe(1200);
    expect(roundHalfUp2(313.04347826)).toBe(313.04);
    expect(roundHalfUp2(0)).toBe(0);
  });

  it('exact rational speed agrees with half-up rounding of the decimal value', () => {
    // 1000.005 m/min exactly: 200001 m over 200 min
    expect(exactSpeed2(200_001, 200 * 60_000)).toBe(1000.01);
    // 72000 m in 60 min, 72000 m in 230 min (fixture 06)
    expect(exactSpeed2(72_000, 3_600_000)).toBe(1200);
    expect(exactSpeed2(72_000, 13_800_000)).toBe(313.04);
    const rng = createRng(1);
    for (let i = 0; i < 2000; i++) {
      const d = rng.int(40_000, 250_000);
      const flight = rng.int(1_500_000, 19_000_000);
      expect(exactSpeed2(d, flight)).toBe(roundHalfUp2((d * 60_000) / flight));
    }
  });

  it('orders exact ties by ring ascending', () => {
    expect(
      buildExpected([
        { ring: 'B', distanceM: 60_000, flightMs: 3_000_000 },
        { ring: 'A', distanceM: 120_000, flightMs: 6_000_000 },
        { ring: 'C', distanceM: 60_000, flightMs: 2_999_999 },
      ]).map((r) => r.ring),
    ).toEqual(['C', 'A', 'B']);
  });
});
