import type { TimerEvent } from './types.js';

export interface TimerClock {
  timerId: string;
  /** 0 before the first power_on; k from the k-th power_on (inclusive) onward. */
  segmentOf(seq: number): number;
  /** Offset in ms (trueTime - clock); 0 in segment 0; null if the segment has no clock_check. */
  offsetFor(seq: number): number | null;
  /** clock + offset, or null when no offset is known. */
  trueTime(seq: number, clock: number): number | null;
}

interface Check {
  seq: number;
  offset: number;
}

function buildClock(timerId: string, events: TimerEvent[]): TimerClock {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const powerOns = [
    ...new Set(sorted.filter((e) => e.type === 'power_on').map((e) => e.seq)),
  ];

  const segmentOf = (seq: number): number => {
    let lo = 0;
    let hi = powerOns.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (powerOns[mid] <= seq) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  // checks per segment (>= 1), ascending by seq
  const checks = new Map<number, Check[]>();
  for (const e of sorted) {
    if (e.type !== 'clock_check') continue;
    const seg = segmentOf(e.seq);
    if (seg === 0) continue;
    const list = checks.get(seg) ?? [];
    list.push({ seq: e.seq, offset: e.trueTime - e.clock });
    checks.set(seg, list);
  }

  const offsetFor = (seq: number): number | null => {
    const seg = segmentOf(seq);
    if (seg === 0) return 0;
    const list = checks.get(seg);
    if (!list) return null;
    let before: Check | undefined;
    for (const c of list) {
      if (c.seq <= seq) before = c;
      else return before ? before.offset : c.offset;
    }
    return before ? before.offset : null;
  };

  return {
    timerId,
    segmentOf,
    offsetFor,
    trueTime: (seq, clock) => {
      const off = offsetFor(seq);
      return off === null ? null : clock + off;
    },
  };
}

export function buildTimerClocks(
  events: TimerEvent[],
): Map<string, TimerClock> {
  const byTimer = new Map<string, TimerEvent[]>();
  for (const e of events) {
    const list = byTimer.get(e.timerId);
    if (list) list.push(e);
    else byTimer.set(e.timerId, [e]);
  }
  const out = new Map<string, TimerClock>();
  for (const [id, list] of byTimer) out.set(id, buildClock(id, list));
  return out;
}
