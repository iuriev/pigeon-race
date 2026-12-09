import type { RawEvent } from '../../src/protocol/normalize.js';

/** FNV-1a 32-bit hash: a per-fixture seed base that does not change when fixtures are added. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++)
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Seeded PRNG (mulberry32): uniform floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates shuffle, then each event is re-sent (inserted at a random position) with probability 0.3. */
export function shuffleWithDuplicates(
  events: RawEvent[],
  rand: () => number,
): RawEvent[] {
  const out = [...events];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  for (const e of events) {
    if (rand() < 0.3)
      out.splice(Math.floor(rand() * (out.length + 1)), 0, structuredClone(e));
  }
  return out;
}
