import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RawEvent } from '../protocol/normalize.js';
import {
  finishRace,
  outboxPath,
  recoverInterrupted,
  resultPath,
  writeOutbox,
  writeResult,
} from './outbox.js';

const EXPECTED = [{ ring: 'UA-1', speed_m_per_min: 1000 }];
const events = (n: number): RawEvent[] =>
  Array.from({ length: n }, (_, i) => ({
    type: 'power_on',
    timer_id: 'sim-loft-01',
    seq: i,
    clock: '2000-01-01T00:00:00Z',
  }));

describe('simulator outbox recovery', () => {
  let dir: string;
  let sent: RawEvent[];
  const send = (e: RawEvent): Promise<void> => {
    sent.push(e);
    return Promise.resolve();
  };
  const quiet = (): void => {};
  const readResult = async (raceId: string): Promise<unknown> =>
    JSON.parse(await readFile(resultPath(dir, raceId), 'utf8'));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sim-outbox-'));
    sent = [];
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('re-delivers every event of an interrupted race, then marks it complete and drops the outbox', async () => {
    const all = events(23);
    await writeOutbox(dir, {
      raceId: 'sim-a-0002',
      expected: EXPECTED,
      events: all,
    });
    await writeResult(dir, {
      raceId: 'sim-a-0002',
      expected: EXPECTED,
      complete: false,
    });

    const recovered = await recoverInterrupted(dir, send, quiet, 4);

    expect(recovered).toEqual(['sim-a-0002']);
    expect(sent).toEqual(all);
    expect(await readResult('sim-a-0002')).toEqual({
      raceId: 'sim-a-0002',
      expected: EXPECTED,
      complete: true,
    });
    expect(await readdir(dir)).toEqual(['sim-a-0002.json']);
  });

  it('recovers a race interrupted before its result file was written', async () => {
    await writeOutbox(dir, {
      raceId: 'sim-a-0003',
      expected: EXPECTED,
      events: events(2),
    });
    expect(await recoverInterrupted(dir, send, quiet)).toEqual(['sim-a-0003']);
    expect(sent).toHaveLength(2);
    expect(await readResult('sim-a-0003')).toMatchObject({ complete: true });
  });

  it('only removes a stale outbox of a race that is already complete', async () => {
    await writeOutbox(dir, {
      raceId: 'sim-a-0001',
      expected: EXPECTED,
      events: events(3),
    });
    await writeResult(dir, {
      raceId: 'sim-a-0001',
      expected: EXPECTED,
      complete: true,
    });
    expect(await recoverInterrupted(dir, send, quiet)).toEqual([]);
    expect(sent).toEqual([]);
    expect(await readdir(dir)).toEqual(['sim-a-0001.json']);
  });

  it('finishRace leaves only the complete result file; other files are ignored', async () => {
    await writeOutbox(dir, {
      raceId: 'r',
      expected: EXPECTED,
      events: events(1),
    });
    await finishRace(dir, 'r', EXPECTED);
    await writeFile(join(dir, '.sim-state'), '{}');
    await writeResult(dir, { raceId: 'legacy', expected: [], complete: false });
    await expect(readFile(outboxPath(dir, 'r'))).rejects.toThrow();
    expect(await recoverInterrupted(dir, send, quiet)).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('a failing send leaves the outbox for the next start', async () => {
    await writeOutbox(dir, {
      raceId: 'sim-b-0001',
      expected: EXPECTED,
      events: events(3),
    });
    await writeResult(dir, {
      raceId: 'sim-b-0001',
      expected: EXPECTED,
      complete: false,
    });
    const failing = (): Promise<void> => Promise.reject(new Error('killed'));
    await expect(recoverInterrupted(dir, failing, quiet)).rejects.toThrow(
      'killed',
    );
    expect(await readResult('sim-b-0001')).toMatchObject({ complete: false });
    expect((await readdir(dir)).sort()).toEqual([
      '.outbox-sim-b-0001.json',
      'sim-b-0001.json',
    ]);
  });

  it('skips an outbox without an expected array with a warning, leaving it in place', async () => {
    const name = '.outbox-sim-c-0001.json';
    await writeFile(
      join(dir, name),
      JSON.stringify({ raceId: 'sim-c-0001', events: events(2) }),
    );
    const lines: string[] = [];

    const recovered = await recoverInterrupted(dir, send, (l) => lines.push(l));

    expect(recovered).toEqual([]);
    expect(sent).toEqual([]);
    expect(await readdir(dir)).toEqual([name]);
    expect(lines).toEqual([
      `[sim] WARNING unreadable outbox ${name}, left in place`,
    ]);
  });
});
