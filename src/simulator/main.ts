import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deliver } from './chaos.js';
import { createRng, generateRace } from './model.js';
import type { ExpectedResult } from './oracle.js';
import { createSender, sleep } from './sender.js';

const DAY = 24 * 60 * 60 * 1000;

const env = {
  appUrl: process.env.APP_URL ?? 'http://app:8080',
  seed: Number(process.env.SIM_SEED ?? 42),
  raceIntervalS: Number(process.env.SIM_RACE_INTERVAL_S ?? 60),
  outDir: process.env.SIM_OUT_DIR ?? '/simout',
};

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
 * Synthetic race dates (one race per synthetic day) continue after the previous run's last race,
 * so timer clocks that never lose power never appear to run backwards across restarts.
 */
const STATE_FILE = (): string => join(env.outDir, '.sim-state');

async function loadNextRelease(startMs: number): Promise<number> {
  const today = Math.floor(startMs / DAY) * DAY + 6 * 60 * 60 * 1000;
  try {
    const state = JSON.parse(await readFile(STATE_FILE(), 'utf8')) as {
      nextReleaseAt?: unknown;
    };
    if (typeof state.nextReleaseAt === 'number' && state.nextReleaseAt > today)
      return state.nextReleaseAt;
  } catch {
    // first run or unreadable state: start today
  }
  return today;
}

async function main(): Promise<void> {
  const startMs = Date.now();
  const runId = startMs.toString(36);
  const rng = createRng(env.seed);
  const send = createSender({ appUrl: env.appUrl });
  const raceIntervalMs = Math.max(0, env.raceIntervalS) * 1000;

  await mkdir(env.outDir, { recursive: true });
  let releaseAt = await loadNextRelease(startMs);
  console.log(
    `[sim] run ${runId} seed=${env.seed} app=${env.appUrl} interval=${env.raceIntervalS}s out=${env.outDir}`,
  );

  for (let raceNo = 1; ; raceNo++) {
    const race = generateRace(rng, runId, raceNo, releaseAt);
    releaseAt += DAY;
    await writeAtomic(
      STATE_FILE(),
      JSON.stringify({ nextReleaseAt: releaseAt }),
    );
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
