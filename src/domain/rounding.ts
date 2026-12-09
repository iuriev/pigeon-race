function shift(n: number, k: number): number {
  const [m, e] = n.toExponential().split('e');
  return Number(`${m}e${Number(e) + k}`);
}

/**
 * Round to 2 decimals, half up, ignoring binary floating-point noise.
 * Input must be finite and non-negative (speeds); non-finite input throws RangeError.
 */
export function roundHalfUp2(x: number): number {
  if (!Number.isFinite(x)) throw new RangeError(`roundHalfUp2: non-finite input ${x}`);
  return shift(Math.round(shift(Number(x.toPrecision(15)), 2)), -2);
}
