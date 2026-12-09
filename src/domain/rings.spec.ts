import { describe, expect, it } from 'vitest';
import { buildRingIndex } from './rings.js';

describe('buildRingIndex', () => {
  const reps = [
    { oldRing: 'A', newRing: 'B' },
    { oldRing: 'B', newRing: 'C' },
  ];

  it('links a chain regardless of delivery order', () => {
    for (const r of [reps, [...reps].reverse()]) {
      const idx = buildRingIndex(r);
      expect(idx.birdOf('A')).toBe(idx.birdOf('C'));
      expect(idx.birdOf('B')).toBe(idx.birdOf('C'));
      expect(idx.birdOf('A')).toBe('A');
    }
  });

  it('keeps unrelated rings separate and unknown rings as themselves', () => {
    const idx = buildRingIndex([...reps, { oldRing: 'D', newRing: 'E' }]);
    expect(idx.birdOf('D')).not.toBe(idx.birdOf('A'));
    expect(idx.birdOf('ZZ')).toBe('ZZ');
  });

  it('treats X->X as harmless', () => {
    const idx = buildRingIndex([{ oldRing: 'X', newRing: 'X' }]);
    expect(idx.birdOf('X')).toBe('X');
  });

  it('does not mutate input', () => {
    const copy = structuredClone(reps);
    buildRingIndex(reps);
    expect(reps).toEqual(copy);
  });

  it('is permutation-independent with cycles and self-loops', () => {
    const base = [
      { oldRing: 'A', newRing: 'B' },
      { oldRing: 'B', newRing: 'A' },
      { oldRing: 'C', newRing: 'C' },
      { oldRing: 'B', newRing: 'D' },
    ];
    const perms = (a: typeof base): (typeof base)[] =>
      a.length <= 1
        ? [a]
        : a.flatMap((x, i) =>
            perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p]),
          );
    for (const p of perms(base)) {
      const idx = buildRingIndex(p);
      expect(['A', 'B', 'C', 'D'].map((r) => idx.birdOf(r))).toEqual([
        'A',
        'A',
        'C',
        'A',
      ]);
    }
  });
});
