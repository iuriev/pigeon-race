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
});
