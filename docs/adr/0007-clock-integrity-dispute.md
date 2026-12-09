# ADR-0007: Chosen dispute — "is a loft's clock cheating?"

## Context
Members argue about the fastest bird, a loft cheating with time, the most reliable bird, a bird
that keeps getting lost, and weather. "One dispute settled well beats several half-done."

## Decision
Settle **clock cheating**: it is the only one the protocol gives hard evidence for, and it directly
protects the correctness of results. `GET /timers/{timer_id}/integrity` returns `ok | suspicious`
with findings:
- check before any outage deviating beyond tolerance (the brief guarantees correct time then);
- two checks in one segment implying different offsets;
- clock going backwards as seq increases within a segment.
Tolerance 2 s (`CLOCK_TOLERANCE_MS`). Results are not altered: findings are evidence for the club,
and the results format is fixed.

## Alternatives
- Reliability / lost birds — computable (finish ratio over a season), but statistics over our own
  simulated data prove little. Weather — no data in the protocol.

## Consequences
The simulator includes a tampered timer so the report shows a real finding out of the box.
