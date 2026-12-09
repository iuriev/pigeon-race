/**
 * Persistence check used by `scripts/clean-clone-check.sh` after `docker compose down` + `up -d`:
 * `GET /races/{RACE_ID}/results` must be non-empty and deep-equal the `expected` of
 * `SIM_OUT_DIR/<RACE_ID>.json` (a race that was complete before `down`). Exit 1 otherwise.
 *
 * Run: `docker compose run --rm -e RACE_ID=<id> verify npx tsx src/tools/verify-persistence.ts`.
 */
import { deepStrictEqual } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_URL = (process.env.APP_URL ?? 'http://localhost:8080').replace(
  /\/$/,
  '',
);
const OUT_DIR = process.env.SIM_OUT_DIR ?? '/simout';
const RACE_ID = process.env.RACE_ID ?? '';

async function main(): Promise<void> {
  if (!RACE_ID) throw new Error('RACE_ID is not set');
  const sim = JSON.parse(
    readFileSync(join(OUT_DIR, `${RACE_ID}.json`), 'utf8'),
  ) as { expected?: unknown; complete?: unknown };
  if (
    sim.complete !== true ||
    !Array.isArray(sim.expected) ||
    sim.expected.length === 0
  ) {
    throw new Error(`${RACE_ID} is not a complete race with finishers`);
  }
  const res = await fetch(
    `${APP_URL}/races/${encodeURIComponent(RACE_ID)}/results`,
    { signal: AbortSignal.timeout(10_000) },
  );
  const got: unknown = await res.json().catch(() => undefined);
  if (res.status !== 200) throw new Error(`GET results: HTTP ${res.status}`);
  if (!Array.isArray(got) || got.length === 0) {
    throw new Error('empty results after restart');
  }
  try {
    deepStrictEqual(got, sim.expected);
  } catch {
    throw new Error(
      `want ${JSON.stringify(sim.expected)}\ngot  ${JSON.stringify(got)}`,
    );
  }
  console.log(
    `[persistence] ${RACE_ID}: ${got.length} finishers, identical to the expected results`,
  );
}

main().catch((err: unknown) => {
  console.error(
    `[persistence] FAIL: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
