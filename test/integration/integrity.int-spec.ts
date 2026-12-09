import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { config } from '../../src/config.js';
import { checkTimerIntegrity } from '../../src/domain/integrity.js';
import type { RawEvent } from '../../src/protocol/normalize.js';
import { loadScenarios, toRaceInput } from '../scenarios/load.js';
import {
  fnv1a,
  mulberry32,
  shuffleWithDuplicates,
} from '../scenarios/permute.js';
import { createTestApp, truncateAll } from './setup.js';

const NOT_FOUND = { message: 'timer not found' };

describe('timer clock integrity (spec §7)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await truncateAll(app);
  });

  const http = () => request(app.getHttpServer());
  const integrity = (timerId: string) =>
    http().get(`/timers/${encodeURIComponent(timerId)}/integrity`);

  async function postAll(events: RawEvent[]): Promise<void> {
    for (const e of events) {
      const res = await http().post('/events').send(e);
      expect([200, 201], JSON.stringify(res.body)).toContain(res.status);
      expect(['accepted', 'duplicate']).toContain(res.body.status);
    }
  }

  const delivered = (seed: string, events: RawEvent[]): RawEvent[] =>
    shuffleWithDuplicates(events, mulberry32(fnv1a(seed)));

  const arrival = (timerId: string, seq: number, clock: string): RawEvent => ({
    type: 'arrival',
    timer_id: timerId,
    seq,
    race_id: 'R1',
    ring: 'UA-1',
    clock,
  });
  const powerOn = (timerId: string, seq: number, clock: string): RawEvent => ({
    type: 'power_on',
    timer_id: timerId,
    seq,
    clock,
  });
  const check = (
    timerId: string,
    seq: number,
    clock: string,
    trueTime: string,
  ): RawEvent => ({
    type: 'clock_check',
    timer_id: timerId,
    seq,
    clock,
    true_time: trueTime,
  });

  const timerEvents: RawEvent[] = [
    // honest
    arrival('T-ok', 1, '2026-06-01T07:00:00Z'),
    check('T-ok', 2, '2026-06-01T07:10:00Z', '2026-06-01T07:10:01Z'),
    // segment-0 check off by 5 min
    check('T-drift', 1, '2026-06-01T07:05:00Z', '2026-06-01T07:00:00Z'),
    // two checks in one segment implying offsets 10 min apart
    powerOn('T-adj', 1, '2000-01-01T00:00:00Z'),
    check('T-adj', 2, '2000-01-01T00:10:00Z', '2026-06-01T07:00:00Z'),
    check('T-adj', 3, '2000-01-01T00:20:00Z', '2026-06-01T07:20:00Z'),
    // clock went backwards (seq 5 -> 6), and a reset that is not a finding (seq 7 -> 8)
    arrival('T-back', 5, '2026-06-01T07:00:00Z'),
    arrival('T-back', 6, '2026-06-01T06:00:00Z'),
    powerOn('T-back', 7, '2000-01-01T00:00:00Z'),
    arrival('T-back', 8, '2000-01-01T00:05:00Z'),
  ];

  it('returns the domain report for posted events (shuffled, re-sent)', async () => {
    await postAll(delivered('int:integrity', timerEvents));
    const domain = toRaceInput(
      [
        ...timerEvents,
        {
          type: 'race',
          race_id: 'R1',
          release_at: '2026-06-01T06:00:00Z',
          entries: [],
          distances_m: {},
        },
      ],
      'R1',
    ).timerEvents;

    const expected = {
      'T-ok': [],
      'T-drift': [['check_deviation_before_outage', 1]],
      'T-adj': [['inconsistent_checks', 3]],
      'T-back': [['clock_went_backwards', 6]],
    };
    for (const [timerId, want] of Object.entries(expected)) {
      const res = await integrity(timerId);
      expect(res.status, timerId).toBe(200);
      expect(res.body, timerId).toEqual(
        checkTimerIntegrity(timerId, domain, config.clockToleranceMs),
      );
      expect(res.body.timerId).toBe(timerId);
      expect(res.body.verdict).toBe(want.length > 0 ? 'suspicious' : 'ok');
      expect(
        (res.body.findings as { code: string; seq: number }[]).map((f) => [
          f.code,
          f.seq,
        ]),
      ).toEqual(want);
    }
    const drift = await integrity('T-drift');
    expect(drift.body.findings[0].detail).toContain('300000 ms');

    const list = await http().get('/timers');
    expect(list.status).toBe(200);
    expect(list.body).toEqual([
      { timerId: 'T-adj', verdict: 'suspicious' },
      { timerId: 'T-back', verdict: 'suspicious' },
      { timerId: 'T-drift', verdict: 'suspicious' },
      { timerId: 'T-ok', verdict: 'ok' },
    ]);
  });

  it('unknown timer -> 404 {"message":"timer not found"}; GET /timers -> []', async () => {
    const res = await integrity('nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);
    const list = await http().get('/timers');
    expect(list.status).toBe(200);
    expect(list.body).toEqual([]);
  });

  it('a timer known only from a power_on or a clock_check is found', async () => {
    await postAll([
      powerOn('T-p', 1, '2000-01-01T00:00:00Z'),
      check('T-c', 1, '2026-06-01T07:00:00Z', '2026-06-01T07:00:00Z'),
    ]);
    for (const timerId of ['T-p', 'T-c']) {
      const res = await integrity(timerId);
      expect(res.status, timerId).toBe(200);
      expect(res.body).toEqual({ timerId, verdict: 'ok', findings: [] });
    }
  });

  it('timer ids with spaces and slashes round-trip URL-encoded and are compared verbatim', async () => {
    const odd = 'loft 1/a ';
    await postAll([
      check(odd, 1, '2026-06-01T07:05:00Z', '2026-06-01T07:00:00Z'),
    ]);
    const res = await integrity(odd);
    expect(res.status).toBe(200);
    expect(res.body.timerId).toBe(odd);
    expect(res.body.verdict).toBe('suspicious');
    const trimmed = await integrity('loft 1/a');
    expect(trimmed.status).toBe(404);
    expect(trimmed.body).toEqual(NOT_FOUND);
  });

  it('fixture 21: deviating segment-0 checks are flagged, results unchanged, report marks finishes', async () => {
    const s = loadScenarios().find(
      (x) => x.file === '21-segment0-deviating-check',
    )!;
    await postAll(delivered('int:integrity:21', s.events));

    const results = await http().get('/races/R-seg0chk21/results');
    expect(results.status).toBe(200);
    expect(results.body).toEqual(s.expected['R-seg0chk21']);

    const a = await integrity('loft-A');
    expect(a.body.verdict).toBe('suspicious');
    expect(
      (a.body.findings as { code: string; seq: number }[]).map((f) => [
        f.code,
        f.seq,
      ]),
    ).toEqual([['check_deviation_before_outage', 1]]);
    expect(a.body.findings[0].detail).toContain('600000 ms');
    const b = await integrity('loft-B');
    expect(
      (b.body.findings as { code: string; seq: number }[]).map((f) => [
        f.code,
        f.seq,
      ]),
    ).toEqual([['check_deviation_before_outage', 2]]);

    const report = await http().get('/races/R-seg0chk21/report');
    expect(report.status).toBe(200);
    const flags = Object.fromEntries(
      (
        report.body.entries as {
          ring: string;
          finish: { timerSuspicious: boolean };
        }[]
      ).map((e) => [e.ring, e.finish.timerSuspicious]),
    );
    expect(flags).toEqual({
      'UA-26-0211': true,
      'UA-26-0212': true,
      'UA-26-0213': true,
    });
  });

  it('report marks an honest timer as not suspicious', async () => {
    await postAll([
      {
        type: 'race',
        race_id: 'R1',
        release_at: '2026-06-01T06:00:00Z',
        entries: [{ ring: 'UA-1', loft_id: 'T-ok' }],
        distances_m: { 'T-ok': 60000 },
      },
      arrival('T-ok', 1, '2026-06-01T07:00:00Z'),
    ]);
    const report = await http().get('/races/R1/report');
    expect(report.body.entries[0].finish.timerSuspicious).toBe(false);
  });
});
