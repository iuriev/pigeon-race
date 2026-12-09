# ADR-0005: Bird identity across ring replacements

## Context
A bird can lose its ring and get a new one; the owner sends `ring_replaced {old_ring, new_ring}`
late or never. Rings are not changed during a race. `entries` holds the ring the bird was registered
with, which may be older than the ring a timer reads.

## Decision
Treat `ring_replaced` events as undirected edges; a connected component of rings is one bird.
An arrival matches an entry if its ring is in the entry ring's component. Chains (A→B→C) and late
delivery work naturally because components are built on read. If one component maps to more than
one entry of the same race, those entries are `ambiguous` and excluded.

## Alternatives
- Directed resolution new → old only — breaks when an entry was registered with a newer ring than
  the one read (unusual but costless to support with undirected components).
- Time-scoped replacements — `ring_replaced` has no timestamp, so impossible.

## Consequences
- If `ring_replaced` never arrives, the bird cannot be linked and is absent from results — the only
  correct behaviour without information; documented.
- Assumes ring numbers are never reused for a different bird.
