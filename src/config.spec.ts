import { parseClockToleranceMs } from './config.js';

describe('parseClockToleranceMs', () => {
  it('defaults to 2000 ms when unset', () => {
    expect(parseClockToleranceMs(undefined)).toBe(2000);
  });

  it.each([
    ['0', 0],
    ['2000', 2000],
    ['1500.5', 1500.5],
    [' 750 ', 750],
  ])('accepts %j', (raw, want) => {
    expect(parseClockToleranceMs(raw)).toBe(want);
  });

  it.each([[''], ['  '], ['abc'], ['-1'], ['Infinity'], ['NaN'], ['2s']])(
    'fails with a clear error for %j',
    (raw) => {
      expect(() => parseClockToleranceMs(raw)).toThrow(
        `CLOCK_TOLERANCE_MS must be a finite number >= 0 (milliseconds), got ${JSON.stringify(raw)}`,
      );
    },
  );
});
