import { SEQ_BLOCK, createRng, generateRace } from './model.js';
import { parseSimEnv, raceSeqBase, readState, runSeqStart } from './state.js';

describe('simulator state across runs', () => {
  it('a quick restart continues seq after the last block used, never reusing one', () => {
    const t0 = Date.UTC(2026, 5, 1);
    // run A starts at t0 and generates 50 races before stopping 2 s later
    const startA = runSeqStart(readState(undefined), t0);
    expect(startA).toBe(t0);
    const lastBaseA = raceSeqBase(startA, 50);
    const saved = readState(JSON.stringify({ nextSeq: lastBaseA + SEQ_BLOCK }));
    // run B restarts 2 s later: start time alone would overlap run A's seqs
    const startB = runSeqStart(saved, t0 + 2000);
    expect(startB).toBe(lastBaseA + SEQ_BLOCK);

    const seqsOf = (base: number) =>
      generateRace(createRng(1), 'x', 1, t0, base)
        .events.filter((e) => e.timer_id === 'sim-loft-01')
        .map((e) => Number(e.seq));
    const a = seqsOf(lastBaseA);
    const b = seqsOf(raceSeqBase(startB, 1));
    expect(Math.min(...b)).toBeGreaterThan(Math.max(...a));
  });

  it('after a long pause the start time wins over the saved seq', () => {
    expect(runSeqStart({ nextSeq: 5000 }, 1_800_000_000_000)).toBe(
      1_800_000_000_000,
    );
  });

  it('ignores unreadable state', () => {
    expect(readState('not json')).toEqual({});
    expect(readState('{"nextSeq":"7","nextReleaseAt":1.5}')).toEqual({
      nextSeq: undefined,
      nextReleaseAt: undefined,
    });
  });
});

describe('parseSimEnv', () => {
  it('uses the defaults', () => {
    expect(parseSimEnv({})).toEqual({
      appUrl: 'http://app:8080',
      seed: 42,
      raceIntervalS: 60,
      outDir: '/simout',
    });
  });

  it('rejects a non-finite seed and an interval below 1 s', () => {
    expect(() => parseSimEnv({ SIM_SEED: 'abc' })).toThrow(/SIM_SEED/);
    expect(() => parseSimEnv({ SIM_RACE_INTERVAL_S: 'x' })).toThrow(
      /SIM_RACE_INTERVAL_S/,
    );
    expect(() => parseSimEnv({ SIM_RACE_INTERVAL_S: '0' })).toThrow(
      /SIM_RACE_INTERVAL_S/,
    );
    expect(
      parseSimEnv({ SIM_RACE_INTERVAL_S: '1', SIM_SEED: '7' }),
    ).toMatchObject({
      raceIntervalS: 1,
      seed: 7,
    });
  });
});
