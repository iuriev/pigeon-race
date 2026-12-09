/**
 * Black-box conformance: replays every `test/scenarios/*.json` fixture against the running app over
 * HTTP (`APP_URL`), shuffled and with re-sent duplicates, and compares `GET /races/{id}/results`
 * with the fixture's `expected`. Every id is prefixed with `<runId>-<fixture>-`, so the check can
 * run repeatedly against a persistent database. Exit 1 on any mismatch.
 *
 * Run: `docker compose run --rm --build verify` (or `APP_URL=... npx tsx src/tools/conformance.ts`).
 */
import { deepStrictEqual } from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { RawEvent } from '../protocol/normalize.js';
import {
  fnv1a,
  mulberry32,
  shuffleWithDuplicates,
} from '../../test/scenarios/permute.js';
import { type ExpectedResult, prefixEvent, prefixExpected } from './prefix.js';

const APP_URL = (process.env.APP_URL ?? 'http://localhost:8080').replace(
  /\/$/,
  '',
);
const DIR = resolve(import.meta.dirname, '../../test/scenarios');

interface Fixture {
  file: string;
  events: Record<string, unknown>[];
  expected: Record<string, ExpectedResult[]>;
}

function loadFixtures(): Fixture[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const json = JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Omit<
        Fixture,
        'file'
      >;
      return {
        file: f.slice(0, -'.json'.length),
        events: json.events,
        expected: json.expected,
      };
    });
}

/** Seeded shuffle with re-sends; at least one event is always re-sent. */
function delivery(events: RawEvent[], seed: number): RawEvent[] {
  const rand = mulberry32(seed);
  const out = shuffleWithDuplicates(events, rand);
  if (out.length === events.length) {
    const copy = structuredClone(events[Math.floor(rand() * events.length)]);
    out.splice(Math.floor(rand() * (out.length + 1)), 0, copy);
  }
  return out;
}

async function post(event: RawEvent): Promise<string> {
  const res = await fetch(`${APP_URL}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  let status: unknown;
  try {
    status = (JSON.parse(text) as { status?: unknown }).status;
  } catch {
    status = undefined;
  }
  if (!res.ok || (status !== 'accepted' && status !== 'duplicate')) {
    throw new Error(
      `POST /events -> ${res.status} ${text} for ${JSON.stringify(event)}`,
    );
  }
  return status;
}

async function runFixture(fx: Fixture, runId: string): Promise<string[]> {
  const prefix = `${runId}-${fx.file}-`;
  const events = fx.events.map((e) => prefixEvent(e, prefix) as RawEvent);
  const expected = prefixExpected(fx.expected, prefix);
  const seed = fnv1a(`conformance:${runId}:${fx.file}`);
  const delivered = delivery(events, seed);
  const statuses: string[] = [];
  for (const e of delivered) statuses.push(await post(e)); // sequential: shuffled order is the arrival order
  const problems: string[] = [];
  if (!statuses.includes('duplicate'))
    problems.push('no re-sent event was reported as duplicate');
  for (const [raceId, want] of Object.entries(expected)) {
    const res = await fetch(
      `${APP_URL}/races/${encodeURIComponent(raceId)}/results`,
      {
        signal: AbortSignal.timeout(10_000),
      },
    );
    const body: unknown = await res.json().catch(() => undefined);
    try {
      deepStrictEqual(res.status, 200);
      deepStrictEqual(body, want);
    } catch {
      problems.push(
        `${JSON.stringify(raceId)}: HTTP ${res.status}\n      want ${JSON.stringify(want)}\n      got  ${JSON.stringify(body)}`,
      );
    }
  }
  console.log(
    `${problems.length === 0 ? 'PASS' : 'FAIL'}  ${fx.file.padEnd(40)} ` +
      `events=${events.length} sent=${delivered.length} races=${Object.keys(expected).length} seed=${seed}`,
  );
  for (const p of problems) console.log(`      ${p}`);
  return problems;
}

async function main(): Promise<void> {
  const runId = `c${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  const fixtures = loadFixtures();
  console.log(
    `[conformance] app=${APP_URL} run=${runId} fixtures=${fixtures.length}`,
  );
  if (fixtures.length === 0) throw new Error(`no fixtures in ${DIR}`);
  let failed = 0;
  for (const fx of fixtures)
    if ((await runFixture(fx, runId)).length > 0) failed++;
  console.log(
    `[conformance] ${fixtures.length - failed}/${fixtures.length} fixtures passed`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error('[conformance] error', err);
  process.exit(1);
});
