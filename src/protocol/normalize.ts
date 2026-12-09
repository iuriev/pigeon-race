import { isNoRaceId, type EventDto } from './event.dto.js';

/** Wire-format event object (fixtures, simulator). */
export type RawEvent = Record<string, unknown>;

export type NormalizedEvent =
  | {
      type: 'race';
      raceId: string;
      releaseAt: number;
      entries: { ring: string; loftId: string }[];
      distancesM: Record<string, number>;
    }
  | {
      type: 'arrival';
      timerId: string;
      seq: number;
      /** null: the arrival carries no race (race_id null, "" or missing). */
      raceId: string | null;
      ring: string;
      clock: number;
    }
  | { type: 'power_on'; timerId: string; seq: number; clock: number }
  | {
      type: 'clock_check';
      timerId: string;
      seq: number;
      clock: number;
      trueTime: number;
    }
  | { type: 'ring_replaced'; oldRing: string; newRing: string };

/** ISO 8601 / RFC 3339 -> epoch ms (UTC). No zone = UTC; sub-ms digits truncated; `T` or a space. */
export function parseInstant(s: string): number {
  // t/z designators are case-insensitive (RFC 3339); canonicalize before Date.parse.
  let v = s.trim().replace(',', '.').toUpperCase();
  // RFC 3339 allows one space instead of `T` between date and time.
  v = v.replace(/^(\d{4}-\d{2}-\d{2}) (?=\d)/, '$1T');
  // keep at most 3 fractional digits (truncate, never round)
  v = v.replace(
    /\.(\d+)/,
    (_m, d: string) => `.${d.slice(0, 3).padEnd(3, '0')}`,
  );
  const m = /(Z|[+-]\d{2}(?::?\d{2})?)$/i.exec(v);
  if (!m) {
    v += 'Z';
  } else if (m[1] !== 'Z') {
    const off = m[1].replace(':', '');
    const norm = `${off.slice(0, 3)}:${off.length > 3 ? off.slice(3) : '00'}`;
    v = v.slice(0, v.length - m[1].length) + norm;
  }
  return Date.parse(v);
}

export function normalizeEvent(dto: EventDto): NormalizedEvent {
  switch (dto.type) {
    case 'race':
      return {
        type: 'race',
        raceId: dto.race_id,
        releaseAt: parseInstant(dto.release_at),
        entries: dto.entries.map((e) => ({ ring: e.ring, loftId: e.loft_id })),
        distancesM: { ...dto.distances_m },
      };
    case 'arrival':
      return {
        type: 'arrival',
        timerId: dto.timer_id,
        seq: dto.seq,
        raceId: isNoRaceId(dto.race_id) ? null : dto.race_id,
        ring: dto.ring,
        clock: parseInstant(dto.clock),
      };
    case 'power_on':
      return {
        type: 'power_on',
        timerId: dto.timer_id,
        seq: dto.seq,
        clock: parseInstant(dto.clock),
      };
    case 'clock_check':
      return {
        type: 'clock_check',
        timerId: dto.timer_id,
        seq: dto.seq,
        clock: parseInstant(dto.clock),
        trueTime: parseInstant(dto.true_time),
      };
    case 'ring_replaced':
      return {
        type: 'ring_replaced',
        oldRing: dto.old_ring,
        newRing: dto.new_ring,
      };
  }
}

export function idempotencyKey(e: NormalizedEvent): string {
  switch (e.type) {
    case 'race':
      return JSON.stringify(['race', e.raceId]);
    case 'arrival':
    case 'power_on':
    case 'clock_check':
      return JSON.stringify(['timer', e.timerId, e.seq]);
    case 'ring_replaced':
      return JSON.stringify(['ring', e.oldRing, e.newRing]);
  }
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Stable serialization: fixed key order, race entries sorted, distances keys sorted. */
export function canonicalJson(e: NormalizedEvent): string {
  switch (e.type) {
    case 'race':
      return JSON.stringify({
        type: e.type,
        raceId: e.raceId,
        releaseAt: e.releaseAt,
        entries: e.entries
          .map((x) => ({ ring: x.ring, loftId: x.loftId }))
          .sort((a, b) => cmp(a.ring, b.ring) || cmp(a.loftId, b.loftId)),
        distancesM: Object.fromEntries(
          Object.entries(e.distancesM).sort(([a], [b]) => cmp(a, b)),
        ),
      });
    case 'arrival':
      return JSON.stringify({
        type: e.type,
        timerId: e.timerId,
        seq: e.seq,
        raceId: e.raceId,
        ring: e.ring,
        clock: e.clock,
      });
    case 'power_on':
      return JSON.stringify({
        type: e.type,
        timerId: e.timerId,
        seq: e.seq,
        clock: e.clock,
      });
    case 'clock_check':
      return JSON.stringify({
        type: e.type,
        timerId: e.timerId,
        seq: e.seq,
        clock: e.clock,
        trueTime: e.trueTime,
      });
    case 'ring_replaced':
      return JSON.stringify({
        type: e.type,
        oldRing: e.oldRing,
        newRing: e.newRing,
      });
  }
}
