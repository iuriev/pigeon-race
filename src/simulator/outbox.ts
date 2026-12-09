import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RawEvent } from '../protocol/normalize.js';
import type { ExpectedResult } from './oracle.js';

/**
 * Durable per-race outbox. A real timer keeps every event until it is acknowledged; the simulator
 * does the same across restarts. Before a race is sent, its full event list is written to
 * `${outDir}/.outbox-<raceId>.json`; it is deleted only after the race's result file says
 * `complete: true`. On startup every race left in an outbox is re-delivered in full (the app
 * treats repeats as idempotent duplicates). Dot-files are ignored by the oracle.
 */

export interface Outbox {
  raceId: string;
  expected: ExpectedResult[];
  events: RawEvent[];
}

export interface SimResultFile {
  raceId: string;
  expected: ExpectedResult[];
  complete: boolean;
}

const OUTBOX_PREFIX = '.outbox-';

export const outboxPath = (outDir: string, raceId: string): string =>
  join(outDir, `${OUTBOX_PREFIX}${raceId}.json`);

export const resultPath = (outDir: string, raceId: string): string =>
  join(outDir, `${raceId}.json`);

export async function writeAtomic(
  path: string,
  content: string,
): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, content);
  await rename(tmp, path);
}

export async function writeOutbox(
  outDir: string,
  outbox: Outbox,
): Promise<void> {
  await writeAtomic(outboxPath(outDir, outbox.raceId), JSON.stringify(outbox));
}

export async function writeResult(
  outDir: string,
  result: SimResultFile,
): Promise<void> {
  await writeAtomic(
    resultPath(outDir, result.raceId),
    `${JSON.stringify(
      {
        raceId: result.raceId,
        expected: result.expected,
        complete: result.complete,
      },
      null,
      2,
    )}\n`,
  );
}

/** Marks the race complete, then drops its outbox (in that order, so a crash in between is harmless). */
export async function finishRace(
  outDir: string,
  raceId: string,
  expected: ExpectedResult[],
): Promise<void> {
  await writeResult(outDir, { raceId, expected, complete: true });
  await rm(outboxPath(outDir, raceId), { force: true });
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

/**
 * Re-delivers every race interrupted by an earlier run: each outbox whose result file is not
 * `complete: true` is re-sent in full (`send` retries until acknowledged), then the race is
 * marked complete and the outbox removed. An outbox of an already complete race is just removed.
 * Returns the ids of the re-delivered races.
 */
export async function recoverInterrupted(
  outDir: string,
  send: (event: RawEvent) => Promise<void>,
  log: (line: string) => void = (line) => console.log(line),
  concurrency = 10,
): Promise<string[]> {
  const names = (await readdir(outDir)).filter(
    (f) => f.startsWith(OUTBOX_PREFIX) && f.endsWith('.json'),
  );
  const recovered: string[] = [];
  for (const name of names.sort()) {
    const outbox = await readJson<Outbox>(join(outDir, name));
    if (
      !outbox ||
      typeof outbox.raceId !== 'string' ||
      !Array.isArray(outbox.events) ||
      !Array.isArray(outbox.expected)
    ) {
      log(`[sim] WARNING unreadable outbox ${name}, left in place`);
      continue;
    }
    const result = await readJson<SimResultFile>(
      resultPath(outDir, outbox.raceId),
    );
    if (result?.complete === true) {
      await rm(join(outDir, name), { force: true });
      continue;
    }
    log(
      `[sim] ${outbox.raceId}: interrupted earlier, re-delivering ${outbox.events.length} events`,
    );
    for (let i = 0; i < outbox.events.length; i += concurrency) {
      await Promise.all(outbox.events.slice(i, i + concurrency).map(send));
    }
    await finishRace(outDir, outbox.raceId, outbox.expected);
    log(`[sim] ${outbox.raceId}: re-delivered, expected results complete`);
    recovered.push(outbox.raceId);
  }
  return recovered;
}
