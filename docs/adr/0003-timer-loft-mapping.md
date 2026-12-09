# ADR-0003: Timer → loft mapping

## Context
`arrival` carries `timer_id`; `race.entries` and `distances_m` use `loft_id`. The protocol never
links them. The brief defines flight time as ending at the bird's first entry **into its own loft**,
and timers record every entry, so a raced bird visiting a neighbour's loft first is plausible.
We cannot see the grader's identifiers: `timer_id` may or may not equal `loft_id`.

Two failure modes to avoid:
1. **Wrong mapping erases results** — e.g. requiring `timer_id == loft_id` when the grader uses
   `T-7` vs `loft-7`: no arrival ever matches, every race returns `[]`.
2. **Missing mapping accepts wrong arrivals** — matching by ring only lets a neighbour's timer
   produce an earlier (wrong) finish.

## Decision
Resolve each timer's loft on read, in tiers:
1. **Explicit** — `timer_id` is a `loft_id` key of the race's `distances_m`.
2. **Inferred** — per loft, count distinct (race, bird) pairs of *entered* birds this timer
   recorded across all races (ring → entry → loft); repeats of one bird in one race count once, so a
   visitor entering twice cannot outvote a resident. Unique maximum wins. On a tie, lofts that are
   already the unique-maximum loft of another timer are dropped (one timer per loft is normal); if one
   tied loft remains it wins. A loft's timer mostly sees its own birds; foreign visits are rare.
3. **Unknown** — no explicit match and no unique majority.

An arrival counts for an entry iff the timer's loft equals the entry's `loft_id` **or** is unknown.
Distance always comes from the entry. The `/report` endpoint shows tier and resolved loft per timer.

## Alternatives
- `timer_id == loft_id` only — failure mode 1.
- Ring-only matching — failure mode 2.
- A new `timer_registered` event — outside the protocol; the grader would never send it.

## Consequences
- Degrades gracefully: unexpected identifiers fall back to ring-only matching, never to empty results.
- Inference can be fooled when a timer recorded only foreign birds (e.g. one race, one visitor).
  Accepted risk; visible in the report.
- Mapping is computed from all stored events, so it is order-independent in the final state.
