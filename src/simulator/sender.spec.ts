import { createSender } from './sender.js';

describe('createSender', () => {
  it('retries non-2xx and network errors with capped exponential backoff until a 2xx', async () => {
    const replies: (() => Response)[] = [
      () => {
        throw new TypeError('fetch failed');
      },
      () => new Response('boom', { status: 503 }),
      () => new Response('bad', { status: 400 }),
      () => new Response('{"status":"accepted"}', { status: 201 }),
    ];
    const calls: RequestInit[] = [];
    const delays: number[] = [];
    const send = createSender({
      appUrl: 'http://app:8080/',
      baseDelayMs: 1000,
      maxDelayMs: 3000,
      log: () => undefined,
      sleep: async (ms) => {
        delays.push(ms);
      },
      fetchFn: (async (url: string, init: RequestInit) => {
        expect(url).toBe('http://app:8080/events');
        calls.push(init);
        return replies[calls.length - 1]();
      }) as unknown as typeof fetch,
    });
    await send({
      type: 'power_on',
      timer_id: 'sim-loft-01',
      seq: 1,
      clock: '2000-01-01T00:00:00Z',
    });
    expect(calls).toHaveLength(4);
    expect(delays).toEqual([1000, 2000, 3000]);
    expect(JSON.parse(String(calls[0].body))).toEqual({
      type: 'power_on',
      timer_id: 'sim-loft-01',
      seq: 1,
      clock: '2000-01-01T00:00:00Z',
    });
  });
});
