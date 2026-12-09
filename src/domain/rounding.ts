/** Round to 2 decimals, half up, ignoring binary floating-point noise. */
export function roundHalfUp2(x: number): number {
  return Number(Math.round(Number(x.toPrecision(15) + 'e2')) + 'e-2');
}
