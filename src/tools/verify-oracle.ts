/**
 * Simulator oracle check: for every `/simout/<raceId>.json` with `complete: true`,
 * `GET /races/{raceId}/results` must deep-equal its `expected`. Prints a table; exit 1 on any
 * mismatch or when no complete race exists yet. Dot-files (`.sim-state`, `.outbox-*`) and `*.tmp` are ignored.
 *
 * Run: `docker compose run --rm --build verify` (or `APP_URL=... SIM_OUT_DIR=... npx tsx src/tools/verify-oracle.ts`).
 */
import { deepStrictEqual } from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_URL = (process.env.APP_URL ?? 'http://localhost:8080').replace(
  /\/$/,
  '',
);
const OUT_DIR = process.env.SIM_OUT_DIR ?? '/simout';

interface SimFile {
  raceId: string;
  expected: { ring: string; speed_m_per_min: number }[];
  complete: boolean;
}

async function main(): Promise<void> {
  const files = readdirSync(OUT_DIR)
    .filter((f) => f.endsWith('.json') && !f.startsWith('.')) // skips .outbox-*.json
    .sort();
  const sims = files.map(
    (f) => JSON.parse(readFileSync(join(OUT_DIR, f), 'utf8')) as SimFile,
  );
  const complete = sims.filter((s) => s.complete === true);
  console.log(
    `[oracle] app=${APP_URL} out=${OUT_DIR} races=${sims.length} complete=${complete.length} in-progress=${sims.length - complete.length}`,
  );
  if (complete.length === 0) {
    console.log('[oracle] FAIL: no complete simulated race to compare');
    process.exit(1);
  }

  let failed = 0;
  console.log(
    `  ${'race'.padEnd(28)} ${'expected'.padStart(8)} ${'got'.padStart(5)}  result`,
  );
  for (const sim of complete) {
    const res = await fetch(
      `${APP_URL}/races/${encodeURIComponent(sim.raceId)}/results`,
      {
        signal: AbortSignal.timeout(10_000),
      },
    );
    const body: unknown = await res.json().catch(() => undefined);
    let ok = true;
    try {
      deepStrictEqual(res.status, 200);
      deepStrictEqual(body, sim.expected);
    } catch {
      ok = false;
      failed++;
    }
    const got = Array.isArray(body) ? String(body.length) : '-';
    console.log(
      `  ${sim.raceId.padEnd(28)} ${String(sim.expected.length).padStart(8)} ${got.padStart(5)}  ${ok ? 'OK' : `MISMATCH (HTTP ${res.status})`}`,
    );
    if (!ok) {
      console.log(`      want ${JSON.stringify(sim.expected)}`);
      console.log(`      got  ${JSON.stringify(body)}`);
    }
  }
  console.log(
    `[oracle] ${complete.length - failed}/${complete.length} complete races match`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error('[oracle] error', err);
  process.exit(1);
});
