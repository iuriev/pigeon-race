/**
 * Ground-truth oracle (ADR-0008). Deliberately independent of `src/domain`: it uses exact integer
 * arithmetic on the model's own true flight times, so it can catch rounding or ordering bugs in the app.
 */

export interface ExpectedResult {
  ring: string;
  speed_m_per_min: number;
}

/** A bird's true finish according to the simulator model. */
export interface TrueFinish {
  ring: string;
  /** Whole metres. */
  distanceM: number;
  /** Finish minus release, in ms. Only strictly positive flights count. */
  flightMs: number;
}

function assertFinish(f: TrueFinish): void {
  if (!Number.isSafeInteger(f.distanceM) || f.distanceM <= 0) {
    throw new RangeError(
      `oracle: distance must be a positive whole number of metres, got ${f.distanceM}`,
    );
  }
  if (!Number.isSafeInteger(f.flightMs) || f.flightMs <= 0) {
    throw new RangeError(
      `oracle: flight must be a positive whole number of ms, got ${f.flightMs}`,
    );
  }
}

/** Speed in m/min rounded half-up to 2 decimals, computed exactly: cents = d * 6_000_000 / ms. */
export function exactSpeed2(distanceM: number, flightMs: number): number {
  assertFinish({ ring: '', distanceM, flightMs });
  const num = BigInt(distanceM) * 6_000_000n;
  const ms = BigInt(flightMs);
  const cents = (2n * num + ms) / (2n * ms);
  return Number(cents) / 100;
}

/**
 * Round a non-negative decimal value to 2 places, half up. The value is read as its shortest
 * 15-significant-digit decimal form, so a double such as 1000.005 (stored as 1000.00499999…)
 * rounds as the decimal it was written as.
 */
export function roundHalfUp2(x: number): number {
  if (!Number.isFinite(x) || x < 0) {
    throw new RangeError(
      `roundHalfUp2: expected a finite non-negative number, got ${x}`,
    );
  }
  if (x === 0) return 0;
  const [mantissa, expPart] = x.toExponential(14).split('e');
  const digits = BigInt(mantissa.replace('.', '')); // 15 significant digits
  // x = digits * 10^(exp - 14), so x * 100 = digits * 10^(exp - 12)
  const shift = Number(expPart) - 12;
  let cents: bigint;
  if (shift >= 0) {
    cents = digits * 10n ** BigInt(shift);
  } else {
    const div = 10n ** BigInt(-shift);
    cents = (2n * digits + div) / (2n * div);
  }
  return Number(cents) / 100;
}

/** Exact comparison of two speeds d1/ms1 vs d2/ms2: negative when a is faster. */
function compareFaster(a: TrueFinish, b: TrueFinish): number {
  const lhs = BigInt(a.distanceM) * BigInt(b.flightMs);
  const rhs = BigInt(b.distanceM) * BigInt(a.flightMs);
  if (lhs !== rhs) return lhs > rhs ? -1 : 1;
  return a.ring < b.ring ? -1 : a.ring > b.ring ? 1 : 0;
}

/** Expected `GET /races/{id}/results`: fastest first by exact speed, exact ties by ring ascending. */
export function buildExpected(
  finishes: readonly TrueFinish[],
): ExpectedResult[] {
  finishes.forEach(assertFinish);
  return [...finishes]
    .sort(compareFaster)
    .map((f) => ({
      ring: f.ring,
      speed_m_per_min: exactSpeed2(f.distanceM, f.flightMs),
    }));
}
