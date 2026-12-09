import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deliver } from './chaos.js';
import { SEQ_BLOCK, createRng, generateRace } from './model.js';
import type { ExpectedResult } from './oracle.js';
import { createSender, sleep } from './sender.js';
import {
  parseSimEnv,
  raceSeqBase,
  readState,
  runSeqStart,
  type SimEnv,
  type SimState,
} from './state.js';

const DAY = 24 * 60 * 60 * 1000;

let env: SimEnv;
try {
  env = parseSimEnv(process.env);
} catch (err) {
  console.error(`[sim] invalid configuration: ${(err as Error).message}`);
  process.exit(1);
}

async function writeAtomic(path: string, content: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, content);
  await rename(tmp, path);
}

async function writeExpected(
  raceId: string,
  expected: ExpectedResult[],
  complete: boolean,
): Promise<void> {
  const file = join(env.outDir, `${raceId}.json`);
  await writeAtomic(
    file,
    `${JSON.stringify({ raceId, expected, complete }, null, 2)}\n`,
  );
}

/**
 * Run-to-run state: synthetic race dates (one race per synthetic day) continue after the previous
 * run's last race, so clocks that never lose power never appear to run backwards; timer seq
 * continues after the last block any run used, so a quick restart never reuses a seq.
 */
const STATE_FILE = (): string => join(env.outDir, '.sim-state');

async function loadState(): Promise<SimState> {
  try {
    return readState(await readFile(STATE_FILE(), 'utf8'));
  } catch {
    return {}; // first run
  }
}

function firstRelease(state: SimState, startMs: number): number {
  const today = Math.floor(startMs / DAY) * DAY + 6 * 60 * 60 * 1000;
  return Math.max(state.nextReleaseAt ?? 0, today);
}

async function main(): Promise<void> {
  const startMs = Date.now();
  const runId = startMs.toString(36);
  const rng = createRng(env.seed);
  const send = createSender({ appUrl: env.appUrl });
  const raceIntervalMs = env.raceIntervalS * 1000;

  await mkdir(env.outDir, { recursive: true });
  const state = await loadState();
  let releaseAt = firstRelease(state, startMs);
  const seqStart = runSeqStart(state, startMs);
  console.log(
    `[sim] run ${runId} seq=${seqStart} seed=${env.seed} app=${env.appUrl} interval=${env.raceIntervalS}s out=${env.outDir}`,
  );

  for (let raceNo = 1; ; raceNo++) {
    const seqBase = raceSeqBase(seqStart, raceNo);
    const race = generateRace(rng, runId, raceNo, releaseAt, seqBase);
    releaseAt += DAY;
    // persisted before any event is sent, so a crash mid-race cannot lead to seq reuse
    const next: SimState = {
      nextReleaseAt: releaseAt,
      nextSeq: seqBase + SEQ_BLOCK,
    };
    await writeAtomic(STATE_FILE(), JSON.stringify(next));
    await writeExpected(race.raceId, race.expected, false);

    const batches = deliver(race.events, rng, { raceLate: raceNo % 3 === 2 });
    const sent = batches.reduce((n, b) => n + b.length, 0);
    console.log(
      `[sim] ${race.raceId}: ${race.events.length} events, ${sent} sends in ${batches.length} batches, ` +
        `${race.expected.length} expected finishers (outage ${race.truth.outageTimer}, tamper ${race.truth.tamperTimer})`,
    );
    const pause = raceIntervalMs / batches.length;
    for (const batch of batches) {
      await Promise.all(batch.map(send));
      await sleep(pause);
    }
    await writeExpected(race.raceId, race.expected, true);
    console.log(
      `[sim] ${race.raceId}: all events acknowledged, expected results complete`,
    );
  }
}

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));

main().catch((err: unknown) => {
  console.error('[sim] fatal', err);
  process.exit(1);
});
