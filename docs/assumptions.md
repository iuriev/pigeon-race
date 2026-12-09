# Assumptions

The brief says the organizers do not answer questions: "if something is missing, decide yourself and write
down the assumption in the repository". This file lists every assumption, one line each, with a link to where it
is recorded and argued. Lines marked *(implementation ruling)* were decided during implementation, after a
reviewer or test agent found a gap. Unless the line says otherwise, the spec or plan was amended before the code changed.

Abbreviations: [spec](specs/001-race-results/spec.md), [plan](specs/001-race-results/plan.md).

## Grading and scope

- The grader replays its own scenario and compares final results with known answers, so no assumption may silently zero results if its identifiers differ from ours. See [spec §1](specs/001-race-results/spec.md#1-intent) and [§2 anti-goals](specs/001-race-results/spec.md#2-goals--non-goals--anti-goals).
- Results must be correct once all of a scenario's events have arrived. Before that they are the best answer from what has arrived. See [spec §6.6](specs/001-race-results/spec.md#66-known-limitation-events-not-yet-delivered) and [ADR-0002](adr/0002-event-store-compute-on-read.md).
- One dispute is settled, clock cheating. Reliability, lost birds and weather are out of scope (weather has no data in the protocol). See [ADR-0007](adr/0007-clock-integrity-dispute.md).
- No authentication, multi-club tenancy, real-time push or horizontal scaling. See [spec §2](specs/001-race-results/spec.md#2-goals--non-goals--anti-goals).
- Club scale (hundreds of birds per race, one season) means computing on every read is fast enough. See [ADR-0002](adr/0002-event-store-compute-on-read.md).

## Ingest (`POST /events`)

- Senders retry any non-2xx, possibly forever, so `4xx` is reserved for payloads that can never become valid. Everything else is stored with `2xx`. See [ADR-0006](adr/0006-idempotency-and-status-codes.md).
- Idempotency keys: `race` → `race_id`; `arrival`, `power_on` and `clock_check` share one `(timer_id, seq)` space per timer; `ring_replaced` → `(old_ring, new_ring)`. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events) and [ADR-0006](adr/0006-idempotency-and-status-codes.md).
- A duplicate is compared after normalization (UTC instants, key order), so `Z`, `+00:00` and `.000Z` resends are duplicates, not conflicts. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- Same key with a different payload: the first version wins (`200 conflict_ignored`), including a resent `race`. There is no version field, and last-write-wins would make results depend on delivery order. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events) and [ADR-0006](adr/0006-idempotency-and-status-codes.md).
- Events that refer to an unknown race, ring or timer are accepted, because later events can make them meaningful. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- *(implementation ruling, final review)* An `arrival` whose `race_id` is null, `""` or missing is accepted: timers also record birds that were not entered in any race. All three forms normalize to "no race" and are one payload. Such an arrival is never a finish and never counts for loft inference, but it keeps its `(timer_id, seq)` key, its place in `seq` order and, with a known offset, bounds unknown times on its timer. A whitespace-only `race_id` is still a blank id → `400`. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- Timestamps without an offset are UTC. Precision is milliseconds; anything finer is truncated. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- *(implementation ruling)* Date-only timestamps and impossible calendar dates (`2026-02-30`) → `400`, rather than silently rolling over. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- *(implementation ruling)* `seq` must be a non-negative safe integer (≤ 2^53−1). Larger values cannot be compared exactly → `400`. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- *(implementation ruling)* Ids are opaque and kept verbatim, with no trimming. Blank or whitespace-only ids → `400`. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- *(implementation ruling)* The basic offset form `+hhmm` is accepted as well as `+hh:mm`. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- *(implementation ruling)* The body is parsed as JSON whatever the `Content-Type`, because a plain `curl -d` sends form encoding and a `400` would make a retrying sender loop forever. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events) and [ADR-0006](adr/0006-idempotency-and-status-codes.md).
- *(implementation ruling)* Timestamp designators are case-insensitive (`t`/`z`, as in RFC 3339). See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- *(implementation ruling, final review)* A space instead of `T` between date and time is accepted (RFC 3339 allows it) and is the same instant, so a resend in the other form is a duplicate. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- *(implementation ruling)* Scalars are coerced: a numeric string for `seq` or a distance is read as a number, and a number for an id or ring is read as its decimal string. Both forms normalize identically, so a resend in the other form is a `duplicate`. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).
- *(implementation ruling, not in the spec)* The body limit is 10 MB, so a large `race` event fits. Strings Postgres cannot store (NUL, lone surrogates) and nesting deeper than 64 levels → `400` instead of a `500` that would be retried forever. Recorded only in code: `src/configure-app.ts` and `src/events/event-validation.pipe.ts`.
- Semantic problems are accepted and handled per entry at compute time. An entry without a positive distance is `invalid_entry`. The same ring listed twice is `ambiguous`. Empty `entries` gives `[]`. `ring_replaced` with `old == new` has no effect. See [spec §5.1](specs/001-race-results/spec.md#51-ingest--post-events).

## Results

- An unknown race (no `race` event) → `404`. A known race returns exactly `[{ring, speed_m_per_min}]` with no other fields. See [spec §5.2](specs/001-race-results/spec.md#52-results--get-racesrace_idresults).
- `ring` in results is the ring from `entries`, even if the timer read a replacement ring. See [spec §5.2](specs/001-race-results/spec.md#52-results--get-racesrace_idresults) and [ADR-0005](adr/0005-ring-identity.md).
- Speed = `distance_m × 60000 / (finish − release_at in ms)`, rounded to 2 decimals half-up with decimal-safe rounding (not `toFixed`). See [spec §6.5](specs/001-race-results/spec.md#65-speed).
- *(implementation ruling)* Results are sorted by exact (unrounded) speed. "From the fastest" is read literally, so birds whose speeds round to the same value keep their true order. Exact ties are broken by `ring` ascending. See [spec §5.2](specs/001-race-results/spec.md#52-results--get-racesrace_idresults).
- *(implementation ruling)* An exact tie means equal at 15 significant digits, so floating-point noise from decimal distances cannot override the ring tiebreak. See [spec §5.2](specs/001-race-results/spec.md#52-results--get-racesrace_idresults).
- *(implementation ruling)* A non-finite speed (an absurd distance) makes that entry `invalid_entry` instead of failing the whole race. See [spec §6.5](specs/001-race-results/spec.md#65-speed).
- Arrivals at or before `release_at` (strictly `>` counts), repeated entries and non-entered rings are ignored. See [spec §6.4](specs/001-race-results/spec.md#64-which-arrival-counts).
- Race ids `.` and `..` are stored, but HTTP clients normalize them out of the URL, so their results cannot be queried. This known limitation is not recorded in the spec; see the README "What is missing".

## Bird identity (rings)

- `ring_replaced` edges are undirected, and a connected component of rings is one bird. Chains and late reports work because the graph is rebuilt on every read. See [spec §6.1](specs/001-race-results/spec.md#61-bird-identity-across-ring-replacements-adr-0005) and [ADR-0005](adr/0005-ring-identity.md).
- A ring number is never reused for a different bird. See [ADR-0005](adr/0005-ring-identity.md).
- If `ring_replaced` never arrives, the bird cannot be linked and is absent from results. See [ADR-0005](adr/0005-ring-identity.md).
- A component that contains more than one entry of the same race makes those entries `ambiguous`, and they are excluded. See [spec §6.1](specs/001-race-results/spec.md#61-bird-identity-across-ring-replacements-adr-0005).

## Timer → loft

- The protocol does not link `timer_id` to `loft_id`. Tiers: explicit (`timer_id` is a `distances_m` key of the race), inferred, or unknown. An unknown loft falls back to ring-only matching. Distance always comes from the entry's loft. See [spec §6.2](specs/001-race-results/spec.md#62-timer--loft-mapping-adr-0003) and [ADR-0003](adr/0003-timer-loft-mapping.md).
- A loft's timer mostly records its own birds; foreign visits are rare. Inference can be fooled when a timer recorded only foreign birds (accepted risk, shown in `/report`). See [ADR-0003](adr/0003-timer-loft-mapping.md).
- *(implementation ruling)* Inference counts distinct (race, bird) pairs, so a visitor entering twice cannot outvote a resident. On a tie, lofts already claimed as another timer's unique maximum are dropped (one timer per loft is the normal case). See [spec §6.2](specs/001-race-results/spec.md#62-timer--loft-mapping-adr-0003) and [ADR-0003](adr/0003-timer-loft-mapping.md).
- *(implementation ruling)* Every read loads all timer events and ring replacements, not only the timers of this race, because the inference tie-break depends on other timers. Reads are O(all events). See [plan Task 7](specs/001-race-results/plan.md#task-7-results-and-report-api).
- *(implementation ruling)* No index on `ring`: events are loaded by race and by timer, so it was dropped as unneeded. See [plan Task 3](specs/001-race-results/plan.md#task-3-event-store-and-post-events) (indexes on `race_id`, `timer_id`, `type`); the wording of [spec §9](specs/001-race-results/spec.md#9-persistence--operations) still mentions a ring index.

## Clock correction

- Each timer's events are ordered by `seq`, never by delivery order. `seq` order equals real-time order within a timer. See [spec §6.3](specs/001-race-results/spec.md#63-clock-correction-adr-0004) and [ADR-0004](adr/0004-clock-correction.md).
- Before the first `power_on` the offset is 0, as the brief guarantees. A `clock_check` there is not applied to results; it is only checked for integrity. See [ADR-0004](adr/0004-clock-correction.md).
- After a `power_on` the offset is `true_time − clock` from the nearest `clock_check` in that segment (preceding preferred). The clock runs at the correct rate, so checks in one segment agree. See [spec §6.3](specs/001-race-results/spec.md#63-clock-correction-adr-0004).
- An unknown offset means an unknown time, never a guess. A bird whose finish might be an unknown-time arrival is `pending_clock_check` until the check arrives. See [ADR-0004](adr/0004-clock-correction.md).
- In a complete scenario every segment with a raced arrival eventually gets its `clock_check` (the brief says the judge checks "later"). See [ADR-0004](adr/0004-clock-correction.md).
- *(implementation ruling)* Unknown times are bounded by the neighbouring known times on the same timer (known arrivals and every `clock_check`'s `true_time`). An unknown arrival that provably happened before release, or after the best known finish, does not block. See [spec §6.4](specs/001-race-results/spec.md#64-which-arrival-counts) and [ADR-0004](adr/0004-clock-correction.md).
- Missing events are not inferred from `seq` gaps (the protocol does not promise contiguous `seq`). Until a late `power_on` is delivered, the arrivals after it are read with offset 0. See [spec §6.6](specs/001-race-results/spec.md#66-known-limitation-events-not-yet-delivered) and [ADR-0004](adr/0004-clock-correction.md).

## Dispute: clock integrity

- Findings: a check before any outage that deviates from true time beyond tolerance, inconsistent checks within a segment, and a clock going backwards within a segment. Tolerance is 2 s (`CLOCK_TOLERANCE_MS`). See [spec §7](specs/001-race-results/spec.md#7-dispute-is-a-lofts-clock-cheating-adr-0007) and [ADR-0007](adr/0007-clock-integrity-dispute.md).
- Findings never alter results. A deviating check proves the clock was touched at some point, not that it was wrong during the race. See [spec §7](specs/001-race-results/spec.md#7-dispute-is-a-lofts-clock-cheating-adr-0007).
- *(implementation ruling)* Each `clock_check` is compared with every earlier check of its segment, which catches slow cumulative drift. In segment 0 a deviating check may also surface as `inconsistent_checks` on a later honest check; both count as evidence. See [spec §7](specs/001-race-results/spec.md#7-dispute-is-a-lofts-clock-cheating-adr-0007).
- *(implementation ruling)* Unknown timer → `404`. `GET /timers` is sorted by `timerId`. The report flags finishes from suspicious timers (`timerSuspicious`). See [spec §7](specs/001-race-results/spec.md#7-dispute-is-a-lofts-clock-cheating-adr-0007).
- *(implementation ruling, final review)* `CLOCK_TOLERANCE_MS` must be a finite number ≥ 0; anything else (blank, non-numeric, negative) stops the app at startup with a clear error. See [spec §7](specs/001-race-results/spec.md#7-dispute-is-a-lofts-clock-cheating-adr-0007).

## Simulator

- The simulator is an independent oracle: it computes expected results from its own model, not from `src/domain`. See [ADR-0008](adr/0008-simulator-as-oracle.md).
- It is deterministic with `SIM_SEED`. Delivery of one race is spread over `SIM_RACE_INTERVAL_S` (default 60 s), and races loop while it runs. See [spec §8](specs/001-race-results/spec.md#8-timer-simulator).
- Race timestamps are synthetic. The first release is 06:00 UTC on the day the simulator starts, or later than the last release in its state file, so a seed reproduces its races up to a constant time shift. Spec §8 says only "synthetic"; the rest is recorded in code (`src/simulator/main.ts`).
- It is restart-safe: race ids carry a run id, and timer `seq` continues from a monotonic base, so a `down`/`up` with persisted data never causes idempotency conflicts. See [spec §8](specs/001-race-results/spec.md#8-timer-simulator) and [ADR-0008](adr/0008-simulator-as-oracle.md).
- *(implementation ruling, final review)* Every simulator timer and loft id is namespaced `sim-loft-01..06`. Loft inference counts arrivals across all stored races, so a simulator timer named like a grader's (`loft-01`) could flip that timer's inferred loft and zero the grader's results. See [spec §8](specs/001-race-results/spec.md#8-timer-simulator).
- *(implementation ruling)* Timer pools: `sim-loft-01..03` get a `power_on` and an honest `clock_check` at the start of every race, plus the mid-race outage. `sim-loft-04..06` never lose power and host the tamper (+7 min, then a segment-0 `clock_check`, then the clock is set right again). Clock state therefore never leaks between races. See [spec §8](specs/001-race-results/spec.md#8-timer-simulator).
- *(implementation ruling)* Durable outbox: a race's full event list is written to `SIM_OUT_DIR` before sending. On restart every incomplete race is re-sent in full (repeats are idempotent duplicates), like a timer that retries until acknowledged. Without it, a `down` mid-race left a `clock_check` without its `power_on` and flagged honest timers. See [spec §8](specs/001-race-results/spec.md#8-timer-simulator).
- *(implementation ruling)* "Repeated entries" in the plan means repeated arrivals of a bird ("повторні заходи" in the brief), not duplicate race entries. See [spec §8](specs/001-race-results/spec.md#8-timer-simulator).

## Operations

- The reviewer has only Docker. `scripts/verify.sh` runs every HTTP call and JSON check in containers. `scripts/clean-clone-check.sh` additionally needs `git`. See [traceability C7](specs/001-race-results/traceability.md#conditions-and-evaluation).
- Data persists in a named volume. Migrations run on app start. The host port is 8080, configurable with `APP_PORT`. See [spec §9](specs/001-race-results/spec.md#9-persistence--operations).
