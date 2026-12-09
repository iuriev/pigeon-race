/** Plain code-unit / numeric comparison (never localeCompare), for deterministic ordering. */
export const cmp = (a: string | number, b: string | number): number =>
  a < b ? -1 : a > b ? 1 : 0;
