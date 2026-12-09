import { parseEvent } from './parse-event.js';

const arrival = {
  type: 'arrival',
  timer_id: 'T1',
  seq: '5',
  race_id: 'R1',
  ring: 'UA-26-0001',
  clock: '2026-06-01T07:00:00Z',
};

describe('parseEvent coercion (spec 5.1 leniency)', () => {
  it('reads numeric-string distances_m values as numbers', () => {
    const r = parseEvent({
      type: 'race',
      race_id: 5,
      release_at: '2026-06-01t06:00:00z',
      entries: [],
      distances_m: { L1: '1000', L2: 2000.5 },
    });
    expect(r).toMatchObject({
      ok: true,
      event: {
        raceId: '5',
        releaseAt: Date.UTC(2026, 5, 1, 6),
        distancesM: { L1: 1000, L2: 2000.5 },
      },
    });
  });

  it.each([
    [{ seq: '1.5' }],
    [{ seq: '-1' }],
    [{ seq: true }],
    [{ timer_id: true }],
    [{ ring: 1e21 }],
  ])('rejects %j', (patch) => {
    expect(parseEvent({ ...arrival, ...patch }).ok).toBe(false);
  });

  it('rejects boolean distances_m value', () => {
    expect(
      parseEvent({
        type: 'race',
        race_id: 'R',
        release_at: '2026-06-01T06:00:00Z',
        entries: [],
        distances_m: { L1: true },
      }).ok,
    ).toBe(false);
  });
});

describe('parseEvent', () => {
  it('accepts arrival with numeric-string seq', () => {
    const r = parseEvent(arrival);
    expect(r).toEqual({
      ok: true,
      event: {
        type: 'arrival',
        timerId: 'T1',
        seq: 5,
        raceId: 'R1',
        ring: 'UA-26-0001',
        clock: Date.UTC(2026, 5, 1, 7, 0, 0),
      },
    });
  });

  it('converts numeric loft_id and ids to strings', () => {
    const r = parseEvent({
      type: 'race',
      race_id: 42,
      release_at: '2026-06-01T05:00:00Z',
      entries: [{ ring: 'A', loft_id: 7 }],
      distances_m: { '7': 55000.5 },
    });
    expect(r).toEqual({
      ok: true,
      event: {
        type: 'race',
        raceId: '42',
        releaseAt: Date.UTC(2026, 5, 1, 5),
        entries: [{ ring: 'A', loftId: '7' }],
        distancesM: { '7': 55000.5 },
      },
    });
  });

  it('passes semantic problems through', () => {
    expect(
      parseEvent({
        type: 'race',
        race_id: 'R',
        release_at: '2026-06-01T05:00:00',
        entries: [],
        distances_m: { L: 0, M: -5 },
      }).ok,
    ).toBe(true);
    expect(
      parseEvent({ type: 'ring_replaced', old_ring: 'A', new_ring: 'A' }).ok,
    ).toBe(true);
  });

  it('accepts leap day, max safe seq, and keeps ids verbatim', () => {
    expect(parseEvent({ ...arrival, clock: '2028-02-29T07:00:00Z' }).ok).toBe(
      true,
    );
    const r = parseEvent({ ...arrival, seq: 9007199254740991, ring: ' A ' });
    expect(r.ok && r.event.type === 'arrival' && r.event.ring).toBe(' A ');
    expect(r.ok && r.event.type === 'arrival' && r.event.seq).toBe(
      9007199254740991,
    );
  });

  it('ignores unknown extra keys', () => {
    expect(parseEvent({ ...arrival, extra: 1 }).ok).toBe(true);
  });

  it('parses power_on and clock_check', () => {
    expect(
      parseEvent({
        type: 'power_on',
        timer_id: 'T',
        seq: 0,
        clock: '2026-06-01T07:00:00Z',
      }).ok,
    ).toBe(true);
    expect(
      parseEvent({
        type: 'clock_check',
        timer_id: 'T',
        seq: 1,
        clock: '2026-06-01T07:00:00Z',
        true_time: '2026-06-01T07:00:05Z',
      }).ok,
    ).toBe(true);
  });

  const bad: [string, unknown][] = [
    ['date only', { ...arrival, clock: '2026-06-01' }],
    ['feb 30', { ...arrival, clock: '2026-02-30T10:00:00Z' }],
    ['feb 31', { ...arrival, clock: '2026-02-31T07:00:00Z' }],
    ['apr 31', { ...arrival, clock: '2026-04-31T07:00:00Z' }],
    ['feb 29 non-leap', { ...arrival, clock: '2026-02-29T07:00:00Z' }],
    ['seq huge string', { ...arrival, seq: '99999999999999999999' }],
    ['seq 1e21', { ...arrival, seq: 1e21 }],
    ['seq 2^53+1', { ...arrival, seq: Number('9007199254740993') }],
    ['blank ring', { ...arrival, ring: '  ' }],
    ['array', []],
    ['string', 'x'],
    ['null', null],
    ['unknown type', { type: 'nope' }],
    ['missing type', {}],
    ['missing ring', { ...arrival, ring: undefined }],
    ['empty ring', { ...arrival, ring: '' }],
    ['object ring', { ...arrival, ring: {} }],
    ['negative seq', { ...arrival, seq: -1 }],
    ['fractional seq', { ...arrival, seq: 1.5 }],
    ['non-numeric seq', { ...arrival, seq: 'abc' }],
    ['empty seq', { ...arrival, seq: '' }],
    ['bad clock', { ...arrival, clock: 'yesterday' }],
    [
      'bad distances',
      {
        type: 'race',
        race_id: 'R',
        release_at: '2026-06-01T05:00:00Z',
        entries: [],
        distances_m: { A: 'far' },
      },
    ],
    [
      'distances array',
      {
        type: 'race',
        race_id: 'R',
        release_at: '2026-06-01T05:00:00Z',
        entries: [],
        distances_m: [1],
      },
    ],
    [
      'entry missing loft_id',
      {
        type: 'race',
        race_id: 'R',
        release_at: '2026-06-01T05:00:00Z',
        entries: [{ ring: 'X' }],
        distances_m: {},
      },
    ],
    [
      'entries not array',
      {
        type: 'race',
        race_id: 'R',
        release_at: '2026-06-01T05:00:00Z',
        entries: 'x',
        distances_m: {},
      },
    ],
  ];
  it.each(bad)('rejects %s', (_n, body) => {
    const r = parseEvent(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBeGreaterThan(0);
  });
});

describe('arrival without a race (spec 5.1)', () => {
  const base = {
    type: 'arrival',
    timer_id: 'T1',
    seq: 5,
    ring: 'NE-1',
    clock: '2026-06-01T07:00:00Z',
  };

  it.each([
    ['null', { race_id: null }],
    ['empty string', { race_id: '' }],
    ['missing', {}],
  ])('accepts race_id %s and normalizes it to raceId null', (_n, patch) => {
    expect(parseEvent({ ...base, ...patch })).toEqual({
      ok: true,
      event: {
        type: 'arrival',
        timerId: 'T1',
        seq: 5,
        raceId: null,
        ring: 'NE-1',
        clock: Date.UTC(2026, 5, 1, 7),
      },
    });
  });

  it.each([[' '], [true], [{}]])('still rejects race_id %j', (raceId) => {
    expect(parseEvent({ ...base, race_id: raceId }).ok).toBe(false);
  });
});
