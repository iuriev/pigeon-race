# ADR-0002: Store raw events, compute results on read

## Context
Events arrive duplicated, out of order, hours late. Corrective events (`clock_check`,
`ring_replaced`, even `race` itself) can arrive after the arrivals they affect. The grader sends
its own scenario and compares final results with known answers.

## Decision
Persist every accepted event as-is (idempotently). `GET /races/{id}/results` loads the race and the
relevant events and runs a **pure function** `computeResults(...)`. No derived state is stored.

## Alternatives
- **B. Materialized projection updated on write** — fast reads, but every late event is a
  re-projection problem (which rows does a late `clock_check` invalidate?). This is precisely where
  failure scenarios break implementations.
- **C. A + cache invalidated per race/timer/ring** — same correctness as A, faster reads; adds
  invalidation logic. Kept as the scaling path; not needed at club scale (hundreds of birds,
  milliseconds per computation).

## Consequences
- Order-independence holds by construction: the same set of events always yields the same result.
- The domain is testable without Nest or a DB, including property tests over permutations.
- Results are "eventually correct": before all events arrive they reflect what is known.
