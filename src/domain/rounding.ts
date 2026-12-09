function shift(n: number, k: number): number {
  const [m, e] = n.toExponential().split('e');
  return Number(`${m}e${Number(e) + k}`);
}

/**
 * Drops binary floating-point noise by keeping 15 significant digits. Shared by rounding and the
 * results sort (spec §5.2: an exact speed tie means equal to 15 significant digits).
 */
export function denoise(x: number): number {
  return Number(x.toPrecision(15));
}

/**
 * Round to 2 decimals, half up, ignoring binary floating-point noise.
 * Input must be finite and non-negative (speeds); non-finite input throws RangeError.
 */
export function roundHalfUp2(x: number): number {
  if (!Number.isFinite(x))
    throw new RangeError(`roundHalfUp2: non-finite input ${x}`);
  return shift(Math.round(shift(denoise(x), 2)), -2);
}
