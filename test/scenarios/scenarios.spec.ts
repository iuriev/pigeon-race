import { describe, expect, it } from 'vitest';
import { computeRaceReport, toResults } from '../../src/domain/race-report.js';
import type { RawEvent } from '../../src/protocol/normalize.js';
import { loadScenarios, toRaceInput } from './load.js';

/** FNV-1a 32-bit hash: a per-fixture seed base that does not change when fixtures are added. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++)
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Seeded PRNG (mulberry32): uniform floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates shuffle, then each event is re-sent (inserted at a random position) with probability 0.3. */
function shuffleWithDuplicates(
  events: RawEvent[],
  rand: () => number,
): RawEvent[] {
  const out = [...events];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  for (const e of events) {
    if (rand() < 0.3)
      out.splice(Math.floor(rand() * (out.length + 1)), 0, structuredClone(e));
  }
  return out;
}

const results = (events: RawEvent[], raceId: string) =>
  toResults(computeRaceReport(toRaceInput(events, raceId)));

const PERMUTATIONS = 25;
const scenarios = loadScenarios();

describe('scenario fixtures', () => {
  it('are all present', () => {
    expect(scenarios.map((s) => s.file)).toEqual([
      '01-basic',
      '02-duplicates',
      '03-race-event-last',
      '04-pre-release-and-repeats',
      '05-non-entered-birds',
      '06-outage-with-check',
      '07-outage-check-missing',
      '08-multiple-outages',
      '09-ring-replaced-chain-late',
      '10-ring-replaced-never',
      '11-foreign-loft-explicit',
      '12-foreign-loft-inferred',
      '13-bad-distance',
      '14-timestamp-formats',
      '15-two-races-same-birds',
      '16-check-before-power-on-seq0',
      '17-two-outages-reverse-checks',
      '18-release-boundary-ms',
      '19-rounding-half-up',
      '20-rounded-tie-order',
      '21-segment0-deviating-check',
      '22-silent-timer-burst-inferred',
      '23-ring-links-drive-inference',
      '24-ring-merge-ambiguous',
      '25-unknown-bound-boundaries',
      '26-simultaneous-races-per-race-loft',
      '27-timer-named-other-race-loft',
      '28-ids-verbatim',
    ]);
  });

  describe.each(scenarios)('$file', ({ file, events, expected }) => {
    const raceIds = Object.keys(expected);

    it('has hand-computed expectations for at least one race', () => {
      expect(raceIds.length).toBeGreaterThan(0);
    });

    it.each(raceIds)(
      '%s: results equal the expected answer in fixture order',
      (raceId) => {
        expect(results(events, raceId)).toEqual(expected[raceId]);
      },
    );

    it.each(raceIds)(
      `%s: results are identical under ${PERMUTATIONS} seeded permutations with random re-sends (p = 0.3)`,
      (raceId) => {
        for (let p = 0; p < PERMUTATIONS; p++) {
          const seed = (fnv1a(file) + p) >>> 0;
          const permuted = shuffleWithDuplicates(events, mulberry32(seed));
          expect(results(permuted, raceId), `seed ${seed}`).toEqual(
            expected[raceId],
          );
        }
      },
    );
  });
});
