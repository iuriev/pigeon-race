import { describe, expect, it } from 'vitest';
import { roundHalfUp2 } from './rounding.js';

describe('roundHalfUp2', () => {
  it.each([
    [2.675, 2.68],
    [1.005, 1.01],
    [100000 / 81, 1234.57],
    [1000, 1000],
    [910.004999, 910],
    [99999.995, 100000],
    [1e-7, 0],
    [5e-7, 0],
    [9.995e-7, 0],
    [1e15, 1e15],
    [1.5e15, 1.5e15],
    [1e21, 1e21],
  ])('rounds %s to %s', (input, expected) => {
    expect(roundHalfUp2(input)).toBe(expected);
  });

  it('throws RangeError on non-finite input', () => {
    expect(() => roundHalfUp2(NaN)).toThrow(RangeError);
    expect(() => roundHalfUp2(Infinity)).toThrow(RangeError);
  });
});
