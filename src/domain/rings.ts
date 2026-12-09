import type { RingReplacement } from './types.js';

export interface RingIndex {
  birdOf(ring: string): string;
}

/** Union-find over ring replacements; the canonical bird id is the smallest ring string of its component. */
export function buildRingIndex(reps: RingReplacement[]): RingIndex {
  const parent = new Map<string, string>();

  const find = (r: string): string => {
    let root = r;
    while ((parent.get(root) ?? root) !== root)
      root = parent.get(root) as string;
    let cur = r;
    while (cur !== root) {
      const next = parent.get(cur) as string;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };

  for (const { oldRing, newRing } of reps) {
    const a = find(oldRing);
    const b = find(newRing);
    if (a === b) {
      if (!parent.has(a)) parent.set(a, a);
      continue;
    }
    // smaller string becomes the root, so the result is order-independent
    const [lo, hi] = a < b ? [a, b] : [b, a];
    parent.set(lo, lo);
    parent.set(hi, lo);
  }

  return { birdOf: (ring) => find(ring) };
}
