import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { config } from '../../src/config.js';
import { computeRaceReport } from '../../src/domain/race-report.js';
import type { RawEvent } from '../../src/protocol/normalize.js';
import { RaceContextRepository } from '../../src/races/race-context.repository.js';
import { createRng, generateRace } from '../../src/simulator/model.js';
import { loadScenarios, toRaceInput } from '../scenarios/load.js';
import {
  fnv1a,
  mulberry32,
  shuffleWithDuplicates,
} from '../scenarios/permute.js';
import { createTestApp, truncateAll } from './setup.js';

const NOT_FOUND = { message: 'race not found' };

describe('race results and report', () => {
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
  const results = (raceId: string) =>
    http().get(`/races/${encodeURIComponent(raceId)}/results`);
  const report = (raceId: string) =>
    http().get(`/races/${encodeURIComponent(raceId)}/report`);

  /** Sequential on purpose: the shuffled order is the real arrival order. */
  async function postAll(events: RawEvent[]): Promise<string[]> {
    const statuses: string[] = [];
    for (const e of events) {
      const res = await http().post('/events').send(e);
      expect([200, 201], JSON.stringify(res.body)).toContain(res.status);
      expect(['accepted', 'duplicate']).toContain(res.body.status);
      statuses.push(res.body.status as string);
    }
    return statuses;
  }

  /** Seeded shuffle with re-sends; guarantees at least one re-sent event per fixture. */
  function deliveryFor(file: string, events: RawEvent[]): RawEvent[] {
    const rand = mulberry32(fnv1a(`int:${file}`));
    const out = shuffleWithDuplicates(events, rand);
    if (out.length === events.length) {
      const copy = structuredClone(events[Math.floor(rand() * events.length)]);
      out.splice(Math.floor(rand() * (out.length + 1)), 0, copy);
    }
    return out;
  }

  const scenarios = loadScenarios();

  it('covers all 29 scenario fixtures', () => {
    expect(scenarios).toHaveLength(29);
  });

  it.each(scenarios.map((s) => [s.file, s] as const))(
    '%s: shuffled, duplicated HTTP delivery gives the expected results',
    async (_file, { file, events, expected }) => {
      const delivered = deliveryFor(file, events);
      expect(delivered.length).toBeGreaterThan(events.length);
      const statuses = await postAll(delivered);
      expect(statuses).toContain('duplicate');
      const repo = app.get(RaceContextRepository);
      for (const [raceId, want] of Object.entries(expected)) {
        const res = await results(raceId);
        expect(res.status, raceId).toBe(200);
        expect(res.body, raceId).toEqual(want);
        // The stored-event path yields the same domain report as the scenario harness.
        const input = await repo.load(raceId);
        expect(input).not.toBeNull();
        expect(computeRaceReport(input!, config.clockToleranceMs)).toEqual(
          computeRaceReport(
            toRaceInput(events, raceId),
            config.clockToleranceMs,
          ),
        );
      }
    },
  );

  const race = (raceId: string) => ({
    type: 'race',
    race_id: raceId,
    release_at: '2026-06-01T06:00:00Z',
    entries: [{ ring: 'UA-1', loft_id: 'L1' }],
    distances_m: { L1: 60000 },
  });
  const arrival = (raceId: string) => ({
    type: 'arrival',
    timer_id: 'T1',
    seq: 1,
    race_id: raceId,
    ring: 'UA-1',
    clock: '2026-06-01T07:00:00Z',
  });

  it('unknown race -> 404 {"message":"race not found"} on results and report', async () => {
    const r1 = await results('nope');
    expect(r1.status).toBe(404);
    expect(r1.body).toEqual(NOT_FOUND);
    const r2 = await report('nope');
    expect(r2.status).toBe(404);
    expect(r2.body).toEqual(NOT_FOUND);
  });

  it('a race id seen only in arrivals is unknown (404) until its race event arrives', async () => {
    await postAll([arrival('R1')]);
    const before = await results('R1');
    expect(before.status).toBe(404);
    expect(before.body).toEqual(NOT_FOUND);
    await postAll([race('R1')]);
    const after = await results('R1');
    expect(after.status).toBe(200);
    expect(after.body).toEqual([{ ring: 'UA-1', speed_m_per_min: 1000 }]);
  });

  it('a race with no arrivals yet -> 200 []', async () => {
    await postAll([race('R1')]);
    const res = await results('R1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('race ids with spaces, slashes and a trailing space round-trip URL-encoded', async () => {
    const odd = 'R 1/spring ';
    await postAll([race(odd), arrival(odd)]);
    const res = await results(odd);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ ring: 'UA-1', speed_m_per_min: 1000 }]);
    const rep = await report(odd);
    expect(rep.status).toBe(200);
    expect(rep.body.raceId).toBe(odd);
    const trimmed = await results('R 1/spring');
    expect(trimmed.status).toBe(404);
    expect(trimmed.body).toEqual(NOT_FOUND);
  });

  it('fixture 07 report shows pending_clock_check with ISO instants', async () => {
    const s = scenarios.find((x) => x.file === '07-outage-check-missing')!;
    await postAll(s.events);
    const res = await report('R-nocheck');
    expect(res.status).toBe(200);
    expect(res.body.raceId).toBe('R-nocheck');
    expect(res.body.releaseAt).toBe('2026-06-01T06:00:00.000Z');
    const byRing = Object.fromEntries(
      (res.body.entries as { ring: string }[]).map((e) => [e.ring, e]),
    );
    expect(byRing['UA-26-0061']).toEqual({
      ring: 'UA-26-0061',
      loftId: 'loft-A',
      status: 'pending_clock_check',
      distanceM: 72000,
      speedMPerMin: null,
      finish: null,
    });
    expect(byRing['UA-26-0062']).toEqual({
      ring: 'UA-26-0062',
      loftId: 'loft-B',
      status: 'finished',
      distanceM: 60000,
      speedMPerMin: 1250,
      finish: {
        timerId: 'loft-B',
        seq: 1,
        ringRead: 'UA-26-0062',
        rawClock: '2026-06-01T06:48:00.000Z',
        trueTime: '2026-06-01T06:48:00.000Z',
        offsetMs: 0,
        loftTier: 'explicit',
        timerSuspicious: false,
      },
    });
  });

  it('report renders raw and corrected instants for a timer with a clock offset (fixture 06)', async () => {
    const s = scenarios.find((x) => x.file === '06-outage-with-check')!;
    await postAll(s.events);
    const res = await report('R-outage');
    expect(res.status).toBe(200);
    const a = (res.body.entries as { ring: string }[]).find(
      (e) => e.ring === 'UA-26-0051',
    );
    // seq 3: clock 2000-01-01T00:30 + (2026-06-01T06:30 - 2000-01-01T00:00) -> 2026-06-01T07:00.
    expect(a).toEqual({
      ring: 'UA-26-0051',
      loftId: 'loft-A',
      status: 'finished',
      distanceM: 72000,
      speedMPerMin: 1200,
      finish: {
        timerId: 'loft-A',
        seq: 3,
        ringRead: 'UA-26-0051',
        rawClock: '2000-01-01T00:30:00.000Z',
        trueTime: '2026-06-01T07:00:00.000Z',
        offsetMs: Date.UTC(2026, 5, 1, 6, 30) - Date.UTC(2000, 0, 1),
        loftTier: 'explicit',
        timerSuspicious: false,
      },
    });
    expect(res.body.timers).toEqual([
      { timerId: 'loft-A', loftId: 'loft-A', tier: 'explicit' },
      { timerId: 'loft-B', loftId: 'loft-B', tier: 'explicit' },
    ]);
  });

  it('GET /races lists received races sorted by id with ISO release times', async () => {
    await postAll([
      { ...race('R2'), release_at: '2026-06-08T06:00:00Z' },
      race('R1'),
      arrival('R3'),
    ]);
    const res = await http().get('/races');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { raceId: 'R1', releaseAt: '2026-06-01T06:00:00.000Z' },
      { raceId: 'R2', releaseAt: '2026-06-08T06:00:00.000Z' },
    ]);
  });
  describe('simulator data never influences grader data (namespaced sim- ids)', () => {
    // A grader race whose timer `loft-01` is not a key of distances_m, so its loft is inferred
    // (spec 6.2 tier 2) from the entered birds it recorded across ALL stored races.
    const graderEvents: RawEvent[] = [
      {
        type: 'race',
        race_id: 'grader-race',
        release_at: '2026-06-01T07:00:00Z',
        entries: [
          { ring: 'G-1', loft_id: 'loft-A' },
          { ring: 'G-2', loft_id: 'loft-A' },
        ],
        distances_m: { 'loft-A': 60000 },
      },
      {
        type: 'arrival',
        timer_id: 'loft-01',
        seq: 1,
        race_id: 'grader-race',
        ring: 'G-1',
        clock: '2026-06-01T08:00:00Z',
      },
      {
        type: 'arrival',
        timer_id: 'loft-01',
        seq: 2,
        race_id: 'grader-race',
        ring: 'G-2',
        clock: '2026-06-01T08:15:00Z',
      },
    ];
    const graderExpected = [
      { ring: 'G-1', speed_m_per_min: 1000 },
      { ring: 'G-2', speed_m_per_min: 800 },
    ];
    // Two simulated races: timer sim-loft-01 records 6-10 entered birds of loft sim-loft-01.
    const simEvents = (): RawEvent[] =>
      [1, 2].flatMap(
        (n) =>
          generateRace(createRng(n), 'haz', n, Date.UTC(2026, 4, n, 6)).events,
      );

    it('a grader timer loft-01 keeps its results next to simulator events on sim-loft-01', async () => {
      const sim = simEvents();
      expect(sim.some((e) => e.timer_id === 'sim-loft-01')).toBe(true);
      await postAll([...sim, ...graderEvents]);
      expect((await results('grader-race')).body).toEqual(graderExpected);
    });

    it('with shared (un-namespaced) ids the same simulator data would zero the grader race', async () => {
      // The hazard this namespace prevents: simulator arrivals on a timer also named `loft-01`
      // outnumber the grader's, flip its inferred loft to the simulator's `loft-01`, and the grader's
      // birds (loft-A) no longer match any timer.
      const shared = simEvents().map(
        (e) =>
          JSON.parse(
            JSON.stringify(e).replace(/sim-loft-/g, 'loft-'),
          ) as RawEvent,
      );
      await postAll([...shared, ...graderEvents]);
      expect((await results('grader-race')).body).toEqual([]);
    });
  });
});
