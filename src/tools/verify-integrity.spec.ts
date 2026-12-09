import {
  flaggedTimers,
  summarize,
  tamperedTimers,
} from './verify-integrity.js';

describe('verify-integrity rules', () => {
  it('summarizes the verdict and the check_deviation_before_outage finding', () => {
    expect(
      summarize({
        timerId: 'loft-05',
        verdict: 'suspicious',
        findings: [
          { code: 'clock_jump', seq: 1 },
          { code: 'check_deviation_before_outage', seq: 2 },
        ],
      }),
    ).toEqual({ verdict: 'suspicious', deviation: true });
    expect(summarize({ verdict: 'ok', findings: [] })).toEqual({
      verdict: 'ok',
      deviation: false,
    });
  });

  it('rejects a body that is not an integrity report', () => {
    expect(() => summarize({ verdict: 'ok' })).toThrow(/unparseable/);
    expect(() => summarize(null)).toThrow(/unparseable/);
  });

  it('a tampered timer must be suspicious with a deviation finding', () => {
    expect(
      tamperedTimers({
        'loft-04': { verdict: 'ok', deviation: false },
        'loft-05': { verdict: 'suspicious', deviation: false },
        'loft-06': { verdict: 'suspicious', deviation: true },
      }),
    ).toEqual(['loft-06']);
    expect(
      tamperedTimers({
        'loft-04': { verdict: 'suspicious', deviation: false },
      }),
    ).toEqual([]);
  });

  it('flags every honest timer whose verdict is not ok', () => {
    expect(
      flaggedTimers({
        'loft-01': { verdict: 'ok', deviation: false },
        'loft-02': { verdict: 'suspicious', deviation: false },
        'loft-03': { verdict: 'suspicious', deviation: true },
      }),
    ).toEqual(['loft-02', 'loft-03']);
  });
});
