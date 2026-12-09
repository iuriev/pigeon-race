import { canonicalJson, idempotencyKey, parseInstant } from './normalize.js';
import { parseEvent } from './parse-event.js';
import type { NormalizedEvent, RawEvent } from './normalize.js';

const T0 = Date.UTC(2026, 5, 1, 7, 12, 30);

function must(raw: RawEvent): NormalizedEvent {
  const r = parseEvent(raw);
  if (!r.ok) throw new Error(r.errors.join('; '));
  return r.event;
}

describe('parseInstant', () => {
  it('accepts a space instead of T (RFC 3339)', () => {
    expect(parseInstant('2026-06-01 07:12:30Z')).toBe(T0);
    expect(parseInstant('2026-06-01 07:12:30')).toBe(T0);
    expect(parseInstant('2026-06-01 10:12:30+03:00')).toBe(T0);
    expect(parseInstant('2026-06-01 07:12:30.123456z')).toBe(T0 + 123);
  });
  it('accepts lowercase t and z', () =>
    expect(parseInstant('2026-06-01t07:12:30z')).toBe(T0));
  it('accepts lowercase t with no zone', () =>
    expect(parseInstant('2026-06-01t07:12:30')).toBe(T0));
  it('accepts lowercase t with an offset', () =>
    expect(parseInstant('2026-06-01t10:12:30+03:00')).toBe(T0));
  it('parses Z', () => expect(parseInstant('2026-06-01T07:12:30Z')).toBe(T0));
  it('parses offsets', () =>
    expect(parseInstant('2026-06-01T10:12:30+03:00')).toBe(T0));
  it('parses a positive basic offset (+hhmm)', () =>
    expect(parseInstant('2026-06-01T10:12:30+0300')).toBe(T0));
  it('parses a negative basic offset (-hhmm) with minutes', () =>
    expect(parseInstant('2026-06-01T04:42:30-0230')).toBe(T0));
  it('accepts basic offsets at the protocol boundary', () =>
    expect(
      must({
        type: 'power_on',
        timer_id: 'T1',
        seq: 1,
        clock: '2026-06-01T04:42:30-0230',
      }),
    ).toEqual({ type: 'power_on', timerId: 'T1', seq: 1, clock: T0 }));
  it('treats no zone as UTC', () =>
    expect(parseInstant('2026-06-01T07:12:30')).toBe(T0));
  it('truncates sub-ms', () =>
    expect(parseInstant('2026-06-01T07:12:30.123456Z')).toBe(T0 + 123));
  it('truncates sub-ms without zone', () =>
    expect(parseInstant('2026-06-01T07:12:30.999999')).toBe(T0 + 999));
});

describe('idempotencyKey', () => {
  it('shares one seq space per timer across timer types', () => {
    const a = must({
      type: 'arrival',
      timer_id: 'T1',
      seq: 3,
      race_id: 'R1',
      ring: 'X',
      clock: '2026-06-01T07:00:00Z',
    });
    const c = must({
      type: 'clock_check',
      timer_id: 'T1',
      seq: 3,
      clock: '2026-06-01T07:00:00Z',
      true_time: '2026-06-01T07:00:01Z',
    });
    expect(idempotencyKey(a)).toBe(idempotencyKey(c));
    expect(idempotencyKey(a)).toBe(JSON.stringify(['timer', 'T1', 3]));
  });

  it('keys race and ring_replaced', () => {
    expect(
      idempotencyKey(
        must({
          type: 'race',
          race_id: 'R1',
          release_at: '2026-06-01T05:00:00Z',
          entries: [],
          distances_m: {},
        }),
      ),
    ).toBe(JSON.stringify(['race', 'R1']));
    expect(
      idempotencyKey(
        must({ type: 'ring_replaced', old_ring: 'A', new_ring: 'B' }),
      ),
    ).toBe(JSON.stringify(['ring', 'A', 'B']));
  });
});

describe('canonicalJson', () => {
  const race = (entries: unknown[]): RawEvent => ({
    type: 'race',
    race_id: 'R1',
    release_at: '2026-06-01T05:00:00Z',
    entries,
    distances_m: { L1: 1000, L2: 2000 },
  });

  it('is independent of entry order', () => {
    const e1 = [
      { ring: 'B', loft_id: 'L1' },
      { ring: 'A', loft_id: 'L2' },
      { ring: 'A', loft_id: 'L1' },
    ];
    expect(canonicalJson(must(race(e1)))).toBe(
      canonicalJson(must(race([...e1].reverse()))),
    );
  });

  it('is independent of distances_m key order', () => {
    const a = must({ ...race([]), distances_m: { L1: 1, L2: 2 } });
    const b = must({ ...race([]), distances_m: { L2: 2, L1: 1 } });
    expect(canonicalJson(a)).toBe(canonicalJson(b));
  });

  it('normalizes equivalent timestamps', () => {
    const base = {
      type: 'arrival',
      timer_id: 'T1',
      seq: 1,
      race_id: 'R1',
      ring: 'X',
    };
    expect(
      canonicalJson(must({ ...base, clock: '2026-06-01T07:00:00Z' })),
    ).toBe(
      canonicalJson(must({ ...base, clock: '2026-06-01T07:00:00+00:00' })),
    );
  });

  it('differs for different payloads', () => {
    const base = { type: 'power_on', timer_id: 'T1', seq: 1 };
    expect(
      canonicalJson(must({ ...base, clock: '2026-06-01T07:00:00Z' })),
    ).not.toBe(canonicalJson(must({ ...base, clock: '2026-06-01T07:00:01Z' })));
  });
});

describe('arrival without a race', () => {
  const base = {
    type: 'arrival',
    timer_id: 'T1',
    seq: 5,
    ring: 'NE-1',
    clock: '2026-06-01T07:00:00Z',
  };

  it('keeps the timer idempotency key', () => {
    expect(idempotencyKey(must({ ...base, race_id: null }))).toBe(
      JSON.stringify(['timer', 'T1', 5]),
    );
  });

  it('null, empty and missing race_id are the same payload (a resend is a duplicate)', () => {
    const a = canonicalJson(must({ ...base, race_id: null }));
    expect(canonicalJson(must({ ...base, race_id: '' }))).toBe(a);
    expect(canonicalJson(must(base))).toBe(a);
    expect(canonicalJson(must({ ...base, race_id: 'R1' }))).not.toBe(a);
  });
});

describe('space date/time separator', () => {
  const base = { type: 'power_on', timer_id: 'T1', seq: 1 };

  it('is the same payload as the T form (a resend is a duplicate)', () => {
    expect(
      canonicalJson(must({ ...base, clock: '2026-06-01 07:00:00Z' })),
    ).toBe(canonicalJson(must({ ...base, clock: '2026-06-01T07:00:00Z' })));
  });

  it.each([
    ['2026-06-01 07:00:00Z'],
    ['2026-06-01 07:00'],
    ['2026-06-01 07:00:00+03:00'],
  ])('accepts %s', (clock) => {
    expect(parseEvent({ ...base, clock }).ok).toBe(true);
  });

  it.each([
    ['2026-06-01\t07:00:00Z'],
    ['2026-06-01  07:00:00Z'],
    ['2026-06-01 '],
    [' 2026-06-01 07:00:00Z'],
  ])('still rejects %j', (clock) => {
    expect(parseEvent({ ...base, clock }).ok).toBe(false);
  });
});
