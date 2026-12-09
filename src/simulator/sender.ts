import type { RawEvent } from '../protocol/normalize.js';

export interface SenderOptions {
  appUrl: string;
  timeoutMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  log?: (line: string) => void;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function describe(event: RawEvent): string {
  if (event.type === 'race') return `race ${String(event.race_id)}`;
  if (event.type === 'ring_replaced')
    return `ring_replaced ${String(event.old_ring)}`;
  return `${String(event.type)} ${String(event.timer_id)}#${String(event.seq)}`;
}

/**
 * `send(event)` POSTs one event and resolves once the app answered 2xx. Any non-2xx or network
 * error/timeout is retried forever with capped exponential backoff, as a real timer would.
 */
export function createSender(
  options: SenderOptions,
): (event: RawEvent) => Promise<void> {
  const {
    appUrl,
    timeoutMs = 5000,
    baseDelayMs = 500,
    maxDelayMs = 30_000,
    log = (line) => console.log(line),
    fetchFn = fetch,
    sleep: wait = sleep,
  } = options;
  const url = `${appUrl.replace(/\/$/, '')}/events`;

  return async function send(event: RawEvent): Promise<void> {
    const body = JSON.stringify(event);
    for (let attempt = 0; ; attempt++) {
      let problem: string;
      try {
        const res = await fetchFn(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await res.text();
        if (res.ok) {
          // A conflict means the simulator re-used an idempotency key with new content: a bug.
          if (text.includes('conflict_ignored'))
            log(`[sim] WARNING conflict_ignored for ${describe(event)}`);
          return;
        }
        problem = `HTTP ${res.status} ${text.slice(0, 200)}`;
      } catch (err) {
        problem =
          err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      }
      const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      log(
        `[sim] retry ${describe(event)} in ${delay} ms (attempt ${attempt + 1}): ${problem}`,
      );
      await wait(delay);
    }
  };
}
