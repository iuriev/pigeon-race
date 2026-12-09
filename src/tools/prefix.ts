/**
 * Black-box helpers for `conformance.ts`: rewrites a scenario fixture so that every id is prefixed
 * with one plain string, letting the fixtures run against a persistent database, again and again,
 * without colliding with earlier runs, with each other or with the simulator's data.
 *
 * A plain string prefix keeps ids that differ only by case or a trailing space distinct
 * (fixture 28) and keeps the code-unit order of rings within a fixture, which exact-tie
 * ordering relies on. Seqs are left alone: timer ids are already unique per prefix.
 */

type Json = Record<string, unknown>;

export interface ExpectedResult {
  ring: string;
  speed_m_per_min: number;
}

const ID_FIELDS = [
  'race_id',
  'timer_id',
  'ring',
  'loft_id',
  'old_ring',
  'new_ring',
] as const;

const pre = (prefix: string, v: unknown): unknown =>
  typeof v === 'string' && v !== '' ? prefix + v : v;

/** Returns a deep copy of one wire event with every id prefixed; other fields are untouched. */
export function prefixEvent(event: Json, prefix: string): Json {
  const out: Json = structuredClone(event);
  for (const f of ID_FIELDS) if (f in out) out[f] = pre(prefix, out[f]);
  if (Array.isArray(out.entries)) {
    out.entries = out.entries.map((e: unknown) => {
      if (e === null || typeof e !== 'object') return e;
      const entry = { ...(e as Json) };
      for (const f of ID_FIELDS)
        if (f in entry) entry[f] = pre(prefix, entry[f]);
      return entry;
    });
  }
  const d = out.distances_m;
  if (d !== null && typeof d === 'object' && !Array.isArray(d)) {
    out.distances_m = Object.fromEntries(
      Object.entries(d as Json).map(([k, v]) => [prefix + k, v]),
    );
  }
  return out;
}

/** Prefixes race ids (keys) and rings in a fixture's `expected`; speeds and order are kept. */
export function prefixExpected(
  expected: Record<string, ExpectedResult[]>,
  prefix: string,
): Record<string, ExpectedResult[]> {
  return Object.fromEntries(
    Object.entries(expected).map(([raceId, rows]) => [
      prefix + raceId,
      rows.map((r) => ({ ...r, ring: prefix + r.ring })),
    ]),
  );
}
