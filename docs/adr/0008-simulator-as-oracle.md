# ADR-0008: Simulator generates ground truth and acts as an oracle

## Context
No real timers or data exist. Testing the app with expectations derived from the app's own code
proves nothing.

## Decision
The simulator generates races from a model with known true flight times, then emits events through
the public protocol with the brief's failure modes (duplicates, retries, shuffling, silent timers,
outages, late/missing `ring_replaced`, pre-release and foreign entries, a tampered timer). It
publishes the expected results computed from its own model (not from `src/domain`), and
`scripts/verify.sh` compares them with `GET /results`.

Restart-safe: race ids carry a run id and timer `seq` continues from a monotonic base, so a
`down`/`up` with persisted data never collides with earlier runs.

## Consequences
An end-to-end check independent of the implementation; deterministic with `SIM_SEED`.
