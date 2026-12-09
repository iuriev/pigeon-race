import { describe, expect, it } from 'vitest';
import { roundHalfUp2 } from './rounding.js';

describe('roundHalfUp2', () => {
  it.each([
    [2.675, 2.68],
    [1.005, 1.01],
    [100000 / 81, 1234.57],
    [1000, 1000],
    [910.004999, 910],
  ])('rounds %s to %s', (input, expected) => {
    expect(roundHalfUp2(input)).toBe(expected);
  });
});
