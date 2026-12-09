/**
 * End-to-end clock-integrity check against the running app (`APP_URL`), with bounded polling:
 *   - tampered timer: at least one of `sim-loft-04..06` is `suspicious` with a
 *     `check_deviation_before_outage` finding (polled up to `TAMPER_TIMEOUT_S`, default 60 s);
 *   - honest outage timers: none of `sim-loft-01..03` is `suspicious` (polled up to `HONEST_TIMEOUT_S`,
 *     default 180 s). An in-flight race can make an outage timer suspicious for a moment (its
 *     clock_check stored before its power_on); interrupted races are re-delivered by the simulator
 *     on restart, so a timer still suspicious at the timeout is a failure.
 * An unknown timer (HTTP 404) fails at once. Exit 1 on failure.
 *
 * Run: `docker compose run --rm verify npx tsx src/tools/verify-integrity.ts`
 * (or `APP_URL=... npx tsx src/tools/verify-integrity.ts`).
 */
import { pathToFileURL } from 'node:url';

const TAMPERED = ['sim-loft-04', 'sim-loft-05', 'sim-loft-06'];
const HONEST = ['sim-loft-01', 'sim-loft-02', 'sim-loft-03'];
const POLL_MS = 3_000;

export interface IntegritySummary {
  verdict: string;
  deviation: boolean;
}

/** Verdict of one integrity report and whether it has a `check_deviation_before_outage` finding. */
export function summarize(report: unknown): IntegritySummary {
  const r = report as { verdict?: unknown; findings?: unknown } | null;
  if (!r || typeof r.verdict !== 'string' || !Array.isArray(r.findings)) {
    throw new Error(`unparseable integrity report: ${JSON.stringify(report)}`);
  }
  const deviation = (r.findings as { code?: unknown }[]).some(
    (f) => f?.code === 'check_deviation_before_outage',
  );
  return { verdict: r.verdict, deviation };
}

/** Timers that prove the tampering: suspicious with a `check_deviation_before_outage` finding. */
export const tamperedTimers = (s: Record<string, IntegritySummary>): string[] =>
  Object.keys(s).filter((t) => s[t].verdict === 'suspicious' && s[t].deviation);

/** Timers whose verdict is not `ok`. */
export const flaggedTimers = (s: Record<string, IntegritySummary>): string[] =>
  Object.keys(s).filter((t) => s[t].verdict !== 'ok');

class FatalError extends Error {}

async function fetchReport(
  appUrl: string,
  timer: string,
): Promise<{ body: string; summary: IntegritySummary }> {
  const res = await fetch(
    `${appUrl}/timers/${encodeURIComponent(timer)}/integrity`,
    { signal: AbortSignal.timeout(10_000) },
  );
  const body = await res.text();
  if (res.status === 404) {
    throw new FatalError(`GET /timers/${timer}/integrity: 404 (timer unknown)`);
  }
  if (!res.ok) {
    throw new Error(`GET /timers/${timer}/integrity: HTTP ${res.status}`);
  }
  return { body, summary: summarize(JSON.parse(body)) };
}

/** Fetches every timer's report; transient errors are retried until the deadline. */
async function fetchAll(
  appUrl: string,
  timers: string[],
  deadline: number,
): Promise<Record<string, { body: string; summary: IntegritySummary }>> {
  for (;;) {
    try {
      const out: Record<string, { body: string; summary: IntegritySummary }> =
        {};
      for (const t of timers) out[t] = await fetchReport(appUrl, t);
      return out;
    } catch (err) {
      if (err instanceof FatalError || Date.now() >= deadline) throw err;
      console.log(`  ${String(err)} ... retrying`);
      await sleep(POLL_MS);
    }
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

const summaries = (
  reports: Record<string, { summary: IntegritySummary }>,
): Record<string, IntegritySummary> =>
  Object.fromEntries(Object.entries(reports).map(([t, r]) => [t, r.summary]));

async function checkTampered(appUrl: string, timeoutS: number): Promise<void> {
  console.log('[integrity] the tampered timer (sim-loft-04..06) is suspicious');
  const deadline = Date.now() + timeoutS * 1000;
  for (;;) {
    const s = summaries(await fetchAll(appUrl, TAMPERED, deadline));
    for (const t of TAMPERED) {
      console.log(
        `  ${t}: ${s[t].verdict}, check_deviation_before_outage=${s[t].deviation ? 1 : 0}`,
      );
    }
    const found = tamperedTimers(s);
    if (found.length > 0) {
      console.log(`[integrity] tampered: ${found.join(' ')}`);
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `no timer in sim-loft-04..06 is suspicious with a check_deviation_before_outage finding after ${timeoutS}s`,
      );
    }
    await sleep(POLL_MS);
  }
}

async function checkHonest(appUrl: string, timeoutS: number): Promise<void> {
  console.log(
    '[integrity] the honest outage timers (sim-loft-01..03) are not suspicious',
  );
  const deadline = Date.now() + timeoutS * 1000;
  for (;;) {
    const reports = await fetchAll(appUrl, HONEST, deadline);
    const flagged = flaggedTimers(summaries(reports));
    if (flagged.length === 0) {
      console.log('[integrity] sim-loft-01..03: ok');
      return;
    }
    if (Date.now() >= deadline) {
      for (const t of flagged) {
        console.log(`  ${t}: ${reports[t].body.slice(0, 2000)}`);
      }
      throw new Error(
        `honest timer(s) still suspicious after ${timeoutS}s: ${flagged.join(' ')}`,
      );
    }
    console.log(
      `  suspicious now: ${flagged.join(' ')} (race in flight) ... re-checking`,
    );
    await sleep(POLL_MS);
  }
}

const seconds = (name: string, fallback: number): number => {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(n) || n < 0)
    throw new Error(`${name} must be a number of seconds`);
  return n;
};

async function main(): Promise<void> {
  const appUrl = (process.env.APP_URL ?? 'http://localhost:8080').replace(
    /\/$/,
    '',
  );
  await checkTampered(appUrl, seconds('TAMPER_TIMEOUT_S', 60));
  await checkHonest(appUrl, seconds('HONEST_TIMEOUT_S', 180));
  console.log('[integrity] OK');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err: unknown) => {
    console.error(
      `[integrity] FAIL: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
