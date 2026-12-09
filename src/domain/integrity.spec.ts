import { describe, expect, it } from 'vitest';
import { checkTimerIntegrity } from './integrity.js';
import type { TimerEvent } from './types.js';

const t = (iso: string) => Date.parse(iso);
const day = (hhmmss: string) => t(`2026-06-01T${hhmmss}Z`);
const arrival = (seq: number, clock: number, timerId = 'T'): TimerEvent => ({
  type: 'arrival',
  timerId,
  seq,
  raceId: 'R',
  ring: 'A',
  clock,
});
const powerOn = (seq: number, clock: number, timerId = 'T'): TimerEvent => ({
  type: 'power_on',
  timerId,
  seq,
  clock,
});
const check = (
  seq: number,
  clock: number,
  trueTime: number,
  timerId = 'T',
): TimerEvent => ({
  type: 'clock_check',
  timerId,
  seq,
  clock,
  trueTime,
});

const TOL = 2000;
const codes = (events: TimerEvent[], tol = TOL) =>
  checkTimerIntegrity('T', events, tol).findings.map((f) => [f.code, f.seq]);

describe('checkTimerIntegrity', () => {
  it('honest timer -> ok with no findings', () => {
    const events = [
      check(1, day('05:00:00'), day('05:00:00')),
      arrival(2, day('06:50:00')),
      arrival(3, day('07:00:00')),
      powerOn(4, t('2000-01-01T00:00:00Z')),
      arrival(5, t('2000-01-01T00:10:00Z')),
      check(6, t('2000-01-01T00:30:00Z'), day('08:00:00')),
      check(7, t('2000-01-01T01:00:00Z'), day('08:30:00')),
    ];
    expect(checkTimerIntegrity('T', events, TOL)).toEqual({
      timerId: 'T',
      verdict: 'ok',
      findings: [],
    });
  });

  it('segment-0 check off by 5 min -> check_deviation_before_outage', () => {
    const rep = checkTimerIntegrity(
      'T',
      [check(3, day('07:05:00'), day('07:00:00'))],
      TOL,
    );
    expect(rep.verdict).toBe('suspicious');
    expect(rep.findings).toHaveLength(1);
    expect(rep.findings[0]).toMatchObject({
      code: 'check_deviation_before_outage',
      seq: 3,
    });
    expect(rep.findings[0].detail).toContain('300000 ms');
  });

  it('segment-0 check off by 1 s with tolerance 2000 -> ok', () => {
    expect(
      checkTimerIntegrity(
        'T',
        [check(3, day('07:00:01'), day('07:00:00'))],
        TOL,
      ),
    ).toEqual({
      timerId: 'T',
      verdict: 'ok',
      findings: [],
    });
  });

  it('tolerance is strict: exactly 2000 ms is ok, 2001 ms is suspicious', () => {
    expect(codes([check(1, day('07:00:02'), day('07:00:00'))])).toEqual([]);
    expect(codes([check(1, day('07:00:00') + 2001, day('07:00:00'))])).toEqual([
      ['check_deviation_before_outage', 1],
    ]);
    expect(codes([check(1, day('07:00:00') - 2001, day('07:00:00'))])).toEqual([
      ['check_deviation_before_outage', 1],
    ]);
  });

  it('the tolerance argument is honoured', () => {
    const events = [check(1, day('07:00:05'), day('07:00:00'))];
    expect(codes(events, 2000)).toEqual([['check_deviation_before_outage', 1]]);
    expect(codes(events, 10000)).toEqual([]);
  });

  it('a check after a power_on is not a segment-0 deviation', () => {
    expect(codes([powerOn(1, 0), check(2, 1000, day('07:00:00'))])).toEqual([]);
  });

  it('two checks in one segment implying offsets differing by 10 min -> inconsistent_checks', () => {
    const rep = checkTimerIntegrity(
      'T',
      [
        powerOn(1, t('2000-01-01T00:00:00Z')),
        check(2, t('2000-01-01T00:10:00Z'), day('07:00:00')),
        check(3, t('2000-01-01T00:20:00Z'), day('07:20:00')),
      ],
      TOL,
    );
    expect(rep.verdict).toBe('suspicious');
    expect(rep.findings).toHaveLength(1);
    expect(rep.findings[0]).toMatchObject({
      code: 'inconsistent_checks',
      seq: 3,
    });
    expect(rep.findings[0].detail).toContain('600000 ms');
  });

  it('checks in different segments may imply different offsets', () => {
    expect(
      codes([
        powerOn(1, 0),
        check(2, 1000, day('07:00:00')),
        powerOn(3, 0),
        check(4, 1000, day('08:00:00')),
      ]),
    ).toEqual([]);
  });

  it('compares a check with every earlier check of its segment, not only the previous one', () => {
    // offsets 0, +1.5 s, +3 s: neighbours differ by 1.5 s, first and last by 3 s.
    expect(
      codes([
        powerOn(1, 0),
        check(2, 1000, 1000),
        check(3, 2000, 3500),
        check(4, 3000, 6000),
      ]),
    ).toEqual([['inconsistent_checks', 4]]);
  });

  it('two segment-0 checks with different deviations report both rules', () => {
    expect(
      codes([
        check(1, day('07:00:00'), day('07:00:00')),
        check(2, day('07:15:00'), day('07:10:00')),
      ]),
    ).toEqual([
      ['check_deviation_before_outage', 2],
      ['inconsistent_checks', 2],
    ]);
  });

  it('arrival seq 5 clock 07:00 then seq 6 clock 06:00 in one segment -> clock_went_backwards', () => {
    const rep = checkTimerIntegrity(
      'T',
      [arrival(5, day('07:00:00')), arrival(6, day('06:00:00'))],
      TOL,
    );
    expect(rep.verdict).toBe('suspicious');
    expect(rep.findings).toHaveLength(1);
    expect(rep.findings[0]).toMatchObject({
      code: 'clock_went_backwards',
      seq: 6,
    });
    expect(rep.findings[0].detail).toContain('3600000 ms');
  });

  it('a power_on reset between them -> no finding', () => {
    expect(
      codes([
        arrival(5, day('07:00:00')),
        powerOn(6, t('2000-01-01T00:00:00Z')),
        arrival(7, t('2000-01-01T00:05:00Z')),
      ]),
    ).toEqual([]);
  });

  it('clock_check and power_on readings count for clock_went_backwards; equal clocks do not', () => {
    expect(codes([powerOn(1, 5000), arrival(2, 4000)])).toEqual([
      ['clock_went_backwards', 2],
    ]);
    expect(
      codes([
        arrival(1, day('07:00:00')),
        check(2, day('06:59:00'), day('06:59:00')),
      ]),
    ).toEqual([['clock_went_backwards', 2]]);
    expect(codes([arrival(1, 5000), arrival(2, 5000)])).toEqual([]);
  });

  it('findings are sorted by seq, then code', () => {
    const rep = checkTimerIntegrity(
      'T',
      [
        arrival(1, day('08:00:00')),
        check(2, day('07:10:00'), day('07:00:00')),
        arrival(3, day('06:00:00')),
      ],
      TOL,
    );
    expect(rep.findings.map((f) => [f.code, f.seq])).toEqual([
      ['check_deviation_before_outage', 2],
      ['clock_went_backwards', 2],
      ['clock_went_backwards', 3],
    ]);
  });

  it('ignores other timers and returns ok for a timer without events', () => {
    const events = [
      arrival(1, day('07:00:00'), 'X'),
      arrival(2, day('06:00:00'), 'X'),
      arrival(1, day('07:00:00')),
    ];
    expect(checkTimerIntegrity('T', events, TOL)).toEqual({
      timerId: 'T',
      verdict: 'ok',
      findings: [],
    });
    expect(checkTimerIntegrity('none', events, TOL)).toEqual({
      timerId: 'none',
      verdict: 'ok',
      findings: [],
    });
  });

  it('is independent of input order and duplicates (power_on deduped by seq)', () => {
    const events = [
      check(1, day('05:00:00'), day('05:10:00')),
      arrival(2, day('06:55:00')),
      arrival(3, day('06:50:00')),
      powerOn(4, 0),
      check(5, 1000, day('07:00:00')),
      arrival(6, 500),
      check(7, 2000, day('07:30:00')),
    ];
    const base = checkTimerIntegrity('T', events, TOL);
    expect(base.findings.map((f) => [f.code, f.seq])).toEqual([
      ['check_deviation_before_outage', 1],
      ['clock_went_backwards', 3],
      ['clock_went_backwards', 6],
      ['inconsistent_checks', 7],
    ]);
    const shuffled = [...events]
      .reverse()
      .concat(events, [events[3], events[0]]);
    expect(checkTimerIntegrity('T', shuffled, TOL)).toEqual(base);
  });
});
