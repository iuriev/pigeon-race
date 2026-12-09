import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp, truncateAll } from './setup.js';

const arrival = {
  type: 'arrival',
  timer_id: 'T1',
  seq: 1,
  race_id: 'R1',
  ring: 'UA-1',
  clock: '2026-06-01T07:12:30Z',
};

describe('POST /events', () => {
  let app: INestApplication;
  let ds: DataSource;

  beforeAll(async () => {
    app = await createTestApp();
    ds = app.get(DataSource);
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await truncateAll(app);
  });

  const post = () => request(app.getHttpServer()).post('/events');
  const count = async (table: string): Promise<number> =>
    Number((await ds.query(`SELECT count(*) AS c FROM ${table}`))[0].c);

  it('accepts a valid arrival with 201 and then reports a duplicate with 200', async () => {
    const first = await post().send(arrival);
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ status: 'accepted' });
    const second = await post().send(arrival);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ status: 'duplicate' });
    expect(await count('events')).toBe(1);
  });

  it('treats +00:00 clock form as a duplicate', async () => {
    await post().send(arrival).expect(201);
    const res = await post().send({
      ...arrival,
      clock: '2026-06-01T07:12:30+00:00',
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'duplicate' });
  });

  it('ignores a different event type with the same timer_id+seq and records the conflict', async () => {
    await post().send(arrival).expect(201);
    const res = await post().send({
      type: 'clock_check',
      timer_id: 'T1',
      seq: 1,
      clock: '2026-06-01T09:00:00Z',
      true_time: '2026-06-01T09:00:00Z',
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'conflict_ignored' });
    const rows = await ds.query('SELECT type FROM events');
    expect(rows).toEqual([{ type: 'arrival' }]);
    expect(await count('event_conflicts')).toBe(1);
  });

  it('accepts a race whose entry has no distance for its loft', async () => {
    const res = await post().send({
      type: 'race',
      race_id: 'R1',
      release_at: '2026-06-01T06:00:00Z',
      entries: [{ ring: 'UA-1', loft_id: 'L9' }],
      distances_m: { L1: 1000 },
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ status: 'accepted' });
  });

  describe('invalid bodies are 400, never 500', () => {
    it.each([
      ['empty array', '[]'],
      ['string', '"x"'],
      ['null', 'null'],
      ['invalid JSON', '{not json'],
      ['unknown type', JSON.stringify({ type: 'nope' })],
      ['missing field', JSON.stringify({ ...arrival, ring: undefined })],
      ['NUL in ring', JSON.stringify({ ...arrival, ring: 'UA\u00001' })],
      [
        'lone surrogate in ring',
        '{"type":"arrival","timer_id":"T1","seq":1,"race_id":"R1","ring":"UA\\ud8001","clock":"2026-06-01T07:12:30Z"}',
      ],
      [
        'NUL in unknown extra field',
        JSON.stringify({ ...arrival, extra: { deep: ['a\u0000b'] } }),
      ],
      [
        'lone surrogate in unknown extra field',
        '{"type":"arrival","timer_id":"T1","seq":1,"race_id":"R1","ring":"UA-1","clock":"2026-06-01T07:12:30Z","x":["\\udc00"]}',
      ],
      [
        'NUL in extra key',
        '{"type":"arrival","timer_id":"T1","seq":1,"race_id":"R1","ring":"UA-1","clock":"2026-06-01T07:12:30Z","k\\u0000":1}',
      ],
    ])('%s', async (_name, body) => {
      const res = await post()
        .set('content-type', 'application/json')
        .send(body);
      expect(res.status).toBe(400);
      expect(await count('events')).toBe(0);
    });

    it('lists validation errors for a parsed-but-invalid event', async () => {
      const res = await post().send({ type: 'nope' });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('invalid event');
      expect(Array.isArray(res.body.errors)).toBe(true);
    });
  });

  it('20 concurrent identical POSTs yield one 201, the rest 200 duplicate, one row', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => post().send(arrival)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const others = results.filter((r) => r.status !== 201);
    expect(others).toHaveLength(19);
    for (const r of others) {
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ status: 'duplicate' });
    }
    expect(await count('events')).toBe(1);
    expect(await count('event_conflicts')).toBe(0);
  });

  it('accepts a race larger than 100 kB (3000 entries)', async () => {
    const entries = Array.from({ length: 3000 }, (_, i) => ({
      ring: `UA-${String(i).padStart(6, '0')}`,
      loft_id: 'L1',
    }));
    const body = {
      type: 'race',
      race_id: 'BIG',
      release_at: '2026-06-01T06:00:00Z',
      entries,
      distances_m: { L1: 100000 },
    };
    expect(JSON.stringify(body).length).toBeGreaterThan(100 * 1024);
    const res = await post().send(body);
    expect(res.status).toBe(201);
  });

  it('records a repeated identical conflicting payload only once', async () => {
    await post().send(arrival).expect(201);
    const other = { ...arrival, ring: 'UA-2' };
    for (let i = 0; i < 3; i++) {
      const res = await post().send(other);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'conflict_ignored' });
    }
    expect(await count('event_conflicts')).toBe(1);
    await post()
      .send({ ...arrival, ring: 'UA-3' })
      .expect(200);
    expect(await count('event_conflicts')).toBe(2);
  });

  describe('leniency (spec 5.1)', () => {
    const json = JSON.stringify(arrival);

    it('accepts a JSON body sent as application/x-www-form-urlencoded', async () => {
      const res = await post()
        .set('content-type', 'application/x-www-form-urlencoded')
        .send(json);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ status: 'accepted' });
    });

    it('accepts a JSON body sent as text/plain', async () => {
      const res = await post().set('content-type', 'text/plain').send(json);
      expect(res.status).toBe(201);
    });

    it('rejects a non-JSON body with 400 for any content type', async () => {
      for (const ct of [
        'application/x-www-form-urlencoded',
        'text/plain',
        'application/json',
      ]) {
        const res = await post()
          .set('content-type', ct)
          .send('type=arrival&x=1');
        expect(res.status).toBe(400);
      }
      expect(await count('events')).toBe(0);
    });

    it('still serves /health and GET routes', async () => {
      await request(app.getHttpServer()).get('/health').expect(200);
    });

    it('accepts lowercase t/z designators, equal to the uppercase form', async () => {
      await post().send(arrival).expect(201);
      const res = await post().send({
        ...arrival,
        clock: '2026-06-01t07:12:30z',
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'duplicate' });
    });

    it('accepts a lowercase t with no zone', async () => {
      await post()
        .send({ ...arrival, clock: '2026-06-01t07:12:30' })
        .expect(201);
    });

    it('accepts a space instead of T, equal to the T form', async () => {
      await post()
        .send({ ...arrival, clock: '2026-06-01 07:12:30Z' })
        .expect(201);
      const res = await post().send(arrival);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'duplicate' });
    });

    it('accepts an arrival whose race_id is null, empty or missing as one race-less event', async () => {
      const noRace: Record<string, unknown> = { ...arrival };
      delete noRace.race_id;
      const first = await post().send({ ...arrival, race_id: null });
      expect(first.status).toBe(201);
      expect(first.body).toEqual({ status: 'accepted' });
      for (const body of [{ ...arrival, race_id: '' }, noRace]) {
        const res = await post().send(body);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ status: 'duplicate' });
      }
      const rows = await ds.query(
        'SELECT race_id, idem_key, payload FROM events',
      );
      expect(rows).toEqual([
        {
          race_id: null,
          idem_key: JSON.stringify(['timer', 'T1', 1]),
          payload: {
            type: 'arrival',
            timerId: 'T1',
            seq: 1,
            raceId: null,
            ring: 'UA-1',
            clock: Date.UTC(2026, 5, 1, 7, 12, 30),
          },
        },
      ]);
    });

    it('rejects a whitespace-only race_id with 400', async () => {
      await post()
        .send({ ...arrival, race_id: ' ' })
        .expect(400);
    });

    it('treats seq "1" and 1 as the same event', async () => {
      const first = await post().send({ ...arrival, seq: '1' });
      expect(first.status).toBe(201);
      const second = await post().send(arrival);
      expect(second.status).toBe(200);
      expect(second.body).toEqual({ status: 'duplicate' });
      expect(await count('events')).toBe(1);
    });

    it('treats timer_id 5 and "5" as the same event', async () => {
      await post()
        .send({ ...arrival, timer_id: 5 })
        .expect(201);
      const res = await post().send({ ...arrival, timer_id: '5' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'duplicate' });
    });

    it('treats a race with string distances as a duplicate of the numeric form', async () => {
      const race = {
        type: 'race',
        race_id: 7,
        release_at: '2026-06-01T06:00:00Z',
        entries: [{ ring: 123, loft_id: 'L1' }],
        distances_m: { L1: 1000 },
      };
      await post().send(race).expect(201);
      const res = await post().send({
        ...race,
        race_id: '7',
        entries: [{ ring: '123', loft_id: 'L1' }],
        distances_m: { L1: '1000' },
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'duplicate' });
    });

    it.each([
      ['fractional seq string', { seq: '1.5' }],
      ['negative seq string', { seq: '-1' }],
      ['unsafe seq string', { seq: '9007199254740993' }],
      ['boolean seq', { seq: true }],
      ['boolean timer_id', { timer_id: true }],
      ['boolean ring', { ring: false }],
      ['non-numeric seq', { seq: 'abc' }],
    ])('still rejects %s with 400', async (_n, patch) => {
      const res = await post().send({ ...arrival, ...patch });
      expect(res.status).toBe(400);
      expect(await count('events')).toBe(0);
    });

    it('rejects a boolean or non-numeric distances_m value with 400', async () => {
      for (const d of [true, 'abc', null]) {
        const res = await post().send({
          type: 'race',
          race_id: 'R',
          release_at: '2026-06-01T06:00:00Z',
          entries: [],
          distances_m: { L1: d },
        });
        expect(res.status).toBe(400);
      }
    });
  });

  it('treats a race with reordered entries and distance keys as a duplicate', async () => {
    const race = {
      type: 'race',
      race_id: 'R2',
      release_at: '2026-06-01T06:00:00Z',
      entries: [
        { ring: 'A', loft_id: 'L1' },
        { ring: 'B', loft_id: 'L2' },
      ],
      distances_m: { L1: 1000, L2: 2000 },
    };
    await post().send(race).expect(201);
    const res = await post().send({
      ...race,
      entries: [...race.entries].reverse(),
      distances_m: { L2: 2000, L1: 1000 },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'duplicate' });
  });

  it('answers 400 for a 100k-level nested body', async () => {
    const depth = 100_000;
    const nested = '['.repeat(depth) + ']'.repeat(depth);
    const body = `{"type":"arrival","timer_id":"T1","seq":1,"race_id":"R1","ring":"UA-1","clock":"2026-06-01T07:12:30Z","x":${nested}}`;
    const res = await post().set('content-type', 'application/json').send(body);
    expect(res.status).toBe(400);
    expect(await count('events')).toBe(0);
  });

  it('accepts a 10-level nested unknown extra field', async () => {
    const res = await post().send({
      ...arrival,
      x: JSON.parse('['.repeat(10) + ']'.repeat(10)),
    });
    expect(res.status).toBe(201);
  });
});
