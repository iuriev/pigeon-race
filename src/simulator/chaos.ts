import type { RawEvent } from '../protocol/normalize.js';
import type { Rng } from './model.js';

export interface DeliverOptions {
  /** Send the `race` event only after some arrivals (club late). Default: rng decides (~1 in 3). */
  raceLate?: boolean;
  /** Probability that an event is sent twice (retry after a lost response). Default 0.15. */
  duplicateRate?: number;
}

/**
 * Turns a race's events (natural order) into delivery batches with the brief's real-world nastiness:
 * shuffling within batches, ~15 % duplicates, one timer that stays silent and then sends everything
 * at once, and in some races the `race` event arriving after arrivals. Every input event is
 * delivered at least once; nothing is ever dropped.
 */
export function deliver(
  events: readonly RawEvent[],
  rng: Rng,
  options: DeliverOptions = {},
): RawEvent[][] {
  const raceLate = options.raceLate ?? rng.chance(1 / 3);
  const duplicateRate = options.duplicateRate ?? 0.15;

  const timerIds = [
    ...new Set(
      events
        .map((e) => e.timer_id)
        .filter((t): t is string => typeof t === 'string'),
    ),
  ];
  const silentTimer = timerIds.length > 0 ? rng.pick(timerIds) : undefined;

  const raceEvents = events.filter((e) => e.type === 'race');
  const silent = events.filter(
    (e) => silentTimer !== undefined && e.timer_id === silentTimer,
  );
  const regular = events.filter(
    (e) => e.type !== 'race' && !silent.includes(e),
  );

  // Regular events in natural order, chunked into small batches.
  const batches: RawEvent[][] = [];
  for (let i = 0; i < regular.length;) {
    const size = rng.int(3, 8);
    batches.push(regular.slice(i, i + size));
    i += size;
  }
  if (batches.length === 0) batches.push([]);

  // The club sends `race` before the start, unless it is late this time.
  if (raceLate) {
    const at = Math.max(
      1,
      Math.floor(batches.length / 2) +
        rng.int(0, Math.floor(batches.length / 3)),
    );
    while (batches.length <= at) batches.push([]);
    batches[at].push(...raceEvents);
  } else {
    batches.unshift([...raceEvents]);
  }

  // The silent timer bursts everything at the end.
  if (silent.length > 0) batches.push([...silent]);

  // Retries: a copy goes out again in the same or a later batch.
  const copies: { at: number; event: RawEvent }[] = [];
  batches.forEach((batch, bi) => {
    for (const e of batch) {
      if (rng.chance(duplicateRate)) {
        copies.push({
          at: rng.int(bi, batches.length - 1),
          event: structuredClone(e),
        });
      }
    }
  });
  for (const c of copies) batches[c.at].push(c.event);

  // Out-of-order delivery within each batch, except that a punctual race event stays first.
  return batches
    .map((batch, bi) => {
      if (bi === 0 && !raceLate) return batch;
      return rng.shuffle([...batch]);
    })
    .filter((b) => b.length > 0);
}
