import { SEQ_BLOCK } from './model.js';

export interface SimEnv {
  appUrl: string;
  seed: number;
  raceIntervalS: number;
  outDir: string;
}

/** Parses the simulator env; throws on a non-finite seed or an interval below 1 s. */
export function parseSimEnv(env: Record<string, string | undefined>): SimEnv {
  const seed = Number(env.SIM_SEED ?? 42);
  const raceIntervalS = Number(env.SIM_RACE_INTERVAL_S ?? 60);
  if (!Number.isFinite(seed)) {
    throw new Error(`SIM_SEED must be a finite number, got "${env.SIM_SEED}"`);
  }
  if (!Number.isFinite(raceIntervalS) || raceIntervalS < 1) {
    throw new Error(
      `SIM_RACE_INTERVAL_S must be a number >= 1, got "${env.SIM_RACE_INTERVAL_S}"`,
    );
  }
  return {
    appUrl: env.APP_URL ?? 'http://app:8080',
    seed,
    raceIntervalS,
    outDir: env.SIM_OUT_DIR ?? '/simout',
  };
}

/** Persisted across runs in `${SIM_OUT_DIR}/.sim-state`. */
export interface SimState {
  nextReleaseAt?: number;
  /** First timer seq not yet used by any run. */
  nextSeq?: number;
}

export function readState(text: string | undefined): SimState {
  if (text === undefined) return {};
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const num = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined;
    return { nextReleaseAt: num(raw.nextReleaseAt), nextSeq: num(raw.nextSeq) };
  } catch {
    return {};
  }
}

/**
 * Seq base of a run: never below a seq an earlier run used (even after a quick restart), and
 * at least the start time in ms, so seq keeps growing across `down`/`up`.
 */
export function runSeqStart(state: SimState, startMs: number): number {
  return Math.max(state.nextSeq ?? 0, startMs);
}

export function raceSeqBase(runSeqStart: number, raceNo: number): number {
  return runSeqStart + (raceNo - 1) * SEQ_BLOCK;
}
