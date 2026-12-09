import { buildTimerClocks } from './clock.js';
import { cmp } from './compare.js';
import type { TimerEvent } from './types.js';

export type IntegrityCode =
  | 'check_deviation_before_outage'
  | 'inconsistent_checks'
  | 'clock_went_backwards';

export interface IntegrityFinding {
  code: IntegrityCode;
  seq: number;
  detail: string;
}

export interface IntegrityReport {
  timerId: string;
  verdict: 'ok' | 'suspicious';
  /** Sorted by seq, then code. */
  findings: IntegrityFinding[];
}

/** Deterministic, input-order-independent key of one timer event. */
const eventKey = (e: TimerEvent): string =>
  JSON.stringify([
    e.seq,
    e.type,
    e.clock,
    e.type === 'arrival'
      ? [e.raceId, e.ring]
      : e.type === 'clock_check'
        ? e.trueTime
        : null,
  ]);

/**
 * Spec §7 / ADR-0007: clock-integrity report for one timer. Only `timerId`'s events are considered;
 * re-sent (identical) events are counted once and input order does not matter. Segments come from
 * clock.ts (each power_on starts a new one). A deviation is a finding only when it is strictly
 * greater than `toleranceMs`.
 */
export function checkTimerIntegrity(
  timerId: string,
  events: TimerEvent[],
  toleranceMs: number,
): IntegrityReport {
  const unique = new Map<string, TimerEvent>();
  for (const e of events) if (e.timerId === timerId) unique.set(eventKey(e), e);
  const sorted = [...unique.entries()]
    .sort(([ka, a], [kb, b]) => a.seq - b.seq || cmp(ka, kb))
    .map(([, e]) => e);

  const findings: IntegrityFinding[] = [];
  const clock = buildTimerClocks(sorted).get(timerId);
  if (clock) {
    // Drift without outage: segment 0 must show the correct time (brief, spec §7).
    for (const e of sorted) {
      if (e.type !== 'clock_check' || clock.segmentOf(e.seq) !== 0) continue;
      const deviation = Math.abs(e.trueTime - e.clock);
      if (deviation > toleranceMs) {
        findings.push({
          code: 'check_deviation_before_outage',
          seq: e.seq,
          detail: `Clock check before any power outage deviates from true time by ${deviation} ms (tolerance ${toleranceMs} ms).`,
        });
      }
    }

    // Inconsistent checks: any two checks in one segment whose offsets differ beyond tolerance.
    // Each check is compared with every earlier check of its segment (via their min/max offset).
    const seen = new Map<number, { min: number; max: number }>();
    for (const e of sorted) {
      if (e.type !== 'clock_check') continue;
      const seg = clock.segmentOf(e.seq);
      const offset = e.trueTime - e.clock;
      const range = seen.get(seg);
      if (!range) {
        seen.set(seg, { min: offset, max: offset });
        continue;
      }
      const diff = Math.max(
        Math.abs(offset - range.min),
        Math.abs(offset - range.max),
      );
      if (diff > toleranceMs) {
        findings.push({
          code: 'inconsistent_checks',
          seq: e.seq,
          detail: `Clock check implies an offset differing by ${diff} ms from an earlier check in the same power segment (tolerance ${toleranceMs} ms).`,
        });
      }
      range.min = Math.min(range.min, offset);
      range.max = Math.max(range.max, offset);
    }

    // Clock went backwards: consecutive events (by seq) in one segment with a decreasing clock.
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      if (
        prev.seq === cur.seq ||
        clock.segmentOf(prev.seq) !== clock.segmentOf(cur.seq)
      )
        continue;
      if (cur.clock < prev.clock) {
        findings.push({
          code: 'clock_went_backwards',
          seq: cur.seq,
          detail: `Clock reading is ${prev.clock - cur.clock} ms earlier than at seq ${prev.seq} in the same power segment.`,
        });
      }
    }
  }

  findings.sort((a, b) => a.seq - b.seq || cmp(a.code, b.code));
  return {
    timerId,
    verdict: findings.length > 0 ? 'suspicious' : 'ok',
    findings,
  };
}
