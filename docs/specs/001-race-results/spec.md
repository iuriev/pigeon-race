# Spec 001 — Race results service

Status: **Approved and implemented** (revised after builder check; amended during implementation and the final review wave)
Brief: https://tl-brief-a01fqoiw2rhoy8.pages.dev/

## 1. Intent

The organizers grade by sending **their own scenario** into the app and comparing
results with known answers ("ми надсилаємо у ваш застосунок власний сценарій і
порівнюємо результати з відомими відповідями"). We cannot see their identifiers or
order of events, so every assumption must degrade gracefully rather than zero results.

A village pigeon club needs a season-long system that turns raw events from loft
timers into trustworthy race results. Timers are unreliable in known ways (retries,
out-of-order delivery, silent periods, power outages that reset the clock), and
owners report ring replacements late or never. The service must produce **correct**
results despite all of that — correctness on the organizers' failure-scenario test is
the primary evaluation criterion.

On top of the mandatory results, we settle **one** club dispute well:
**"Is a loft's clock cheating?"** (see §7).

## 2. Goals / non-goals / anti-goals

Goals
- G1. Implement the protocol exactly: `POST /events`, `GET /races/{race_id}/results`.
- G2. Results are correct regardless of delivery order, duplication, delay, or late
  corrective events (`clock_check`, `ring_replaced`, `race`).
- G3. `docker compose up` starts app + PostgreSQL + timer simulator; data survives
  `docker compose down` / `up`; runs on amd64 and arm64; free images only.
- G4. A reviewer with only Docker can, within 30 minutes: understand the app, run it,
  run the tests, read why decisions were made and how AI agents were used.
- G5. Clock-integrity report per timer (the chosen dispute).

Non-goals
- UI design (a minimal read-only page and Swagger UI ship, nothing more). Authentication. Multi-club tenancy. Weather. Bird reliability statistics.
- Real-time push of results. Horizontal scaling.

Anti-goals (would be a failure even if it "works")
- An assumption that silently zeroes results if the organizers' data shapes differ
  from our guess (e.g. requiring `timer_id == loft_id`).
- Results that depend on the order events arrived in.
- Extra fields in the results payload that could break a strict comparison.
- A reviewer needing Node, cloud accounts or manual steps beyond Docker.

## 3. Stack (decided)

| Concern | Choice | Why |
|---|---|---|
| Language / framework | TypeScript, NestJS | Author's daily stack; DI and modules keep HTTP, persistence and domain apart |
| Database | PostgreSQL 16 (official image, multi-arch) | Unique constraints give idempotency for free; `jsonb` for raw payloads |
| DB access | TypeORM 1.x (`@nestjs/typeorm`), committed migrations run on start | Team's daily ORM; pure JS (`pg`) → no arm64 risk |
| Validation | class-validator + class-transformer; custom pipe dispatches on `type` to the event's DTO class | Standard Nest approach used at work |
| Tests | Vitest (Nest 12 default for ESM projects); integration tests against real Postgres | Nest 12 is ESM-only; Jest needs extra ESM workarounds |
| Runtime image | `node:24-alpine` (Node 24 LTS, multi-arch) | Nest 12 needs `require(esm)`-capable Node |

Details in ADR-0001.

## 4. Architecture (decided: approach A)

**Store raw events, compute results on read** (ADR-0002).

```
timers/simulator ──POST /events──► EventsController ─► EventValidationPipe (class-validator)
                                        │
                                        ▼
                                 EventStore (Postgres, idempotent insert)
                                        │
GET /races/:id/results ─► RacesController ─► RaceContextRepository: snapshot load of
                         the race + all timer events + ring replacements
                                        │
                                        ▼
                 domain/computeRaceReport(input) → toResults(report)  ← pure, no I/O
```

- `src/domain/` — pure functions, no Nest, no DB. All tricky logic lives here and is
  unit-tested with table-driven scenarios.
- `src/events/`, `src/races/`, `src/timers/` — Nest modules: events (ingest), races (results,
  report), timers (integrity).
- `src/db/` — TypeORM entities, data source, migrations (run automatically on app start).
- `src/simulator/` — separate entrypoint, same image, own compose service.
- `src/protocol/` — event DTO classes (class-validator) + normalization, shared by API and simulator.

Alternatives considered: materialized projection updated on write (B); A + cache
invalidated per race/timer (C). B makes every late event a re-projection problem —
exactly where failure tests bite. C is the scaling path for A if ever needed.

## 5. Protocol behaviour

### 5.1 Ingest — `POST /events`

One JSON event per request. Types: `race`, `arrival`, `power_on`, `clock_check`,
`ring_replaced` (fields as in the brief).

| Situation | Response |
|---|---|
| New valid event | `201 {"status":"accepted"}` |
| Exact duplicate (same idempotency key, same normalized payload) | `200 {"status":"duplicate"}` |
| Same idempotency key, different payload | `200 {"status":"conflict_ignored"}` — first version is kept; the conflict is logged and kept in `event_conflicts` as an audit trail (not exposed via the API) |
| Syntactically unusable: malformed JSON, unknown `type`, required field missing or wrong type, unparseable timestamp | `400` with validation error details |

**Principle (ADR-0006):** senders retry on any non-2xx, possibly forever, so a 4xx is
reserved for payloads that can *never* become valid. Anything we can store, we store
with 2xx; semantic problems are handled at compute time and surfaced in the report (entry statuses).

Idempotency keys (ADR-0006):
- `race` → `race_id`
- `arrival`, `power_on`, `clock_check` → (`timer_id`, `seq`) — one seq space per timer
- `ring_replaced` → (`old_ring`, `new_ring`)

"Same payload" is compared after normalization (timestamps parsed to UTC instants,
key order irrelevant), so `...Z` vs `...+00:00` vs `.000Z` are duplicates, not conflicts.

Accepted even if they reference unknown things: an `arrival` for a race we have not
seen yet, a ring not in any race, a timer we have never heard of. Late context must
be able to make them meaningful later.

An `arrival` without a race — `race_id` null, `""` or missing (timers also record birds that
were not entered in any race) — is accepted (`201`) and normalized to "no race": the three forms
are the same payload, so a resend in another form is a `duplicate`. Its idempotency key is still
(`timer_id`, `seq`). It is never a finish candidate (§6.4.1) and never counts for loft inference
(§6.2), but it takes part in its timer's `seq` order and, when its offset is known, it is a
known-time point for bounding unknown times (§6.4.2). A whitespace-only `race_id` stays a blank
id → `400`.

Validation rules (structural → `400`):
- Timestamps: ISO 8601 (brief example `2026-06-01T07:12:30Z`); date and time separated by `T`
  or a single space (RFC 3339 allows the space; both forms are the same instant, so a resend in
  the other form is a `duplicate`), with `Z` or an explicit
  offset (extended `+hh:mm` or basic `+hhmm`), normalized to UTC; no offset → treated as UTC. Millisecond precision
  (sub-ms truncated). A date-only value or an impossible calendar date (`2026-02-30`) is
  unparseable → `400` (an event instant needs a time; silently rolling dates over would corrupt data).
- `seq`: non-negative safe integer (≤ 2^53−1; larger values cannot be compared exactly → `400`).
  Ids must not be blank (whitespace-only → `400`); otherwise ids are opaque and kept verbatim. Strings for ids/rings (non-empty). `entries` an array of
  `{ring, loft_id}`, `distances_m` an object of numbers.
- Leniency (ADR-0006: a 4xx must mean "can never become valid"):
  - `POST /events` parses the body as JSON whatever the `Content-Type` (a plain
    `curl -d` sends `application/x-www-form-urlencoded`); a body that is not JSON → `400`.
  - Timestamp designators are case-insensitive (`t`/`z` as in RFC 3339).
  - Scalar coercion: a numeric string for `seq` or a `distances_m` value is read as the
    number; a number given for an id/ring is read as its decimal string. Coerced and
    native forms normalize identically, so a resend in the other form is a `duplicate`.

Semantic issues (→ still `2xx`, handled at compute time):
- Race entry whose `loft_id` has no positive distance → that entry is `invalid_entry`,
  excluded; the rest of the race is computed.
- Same ring listed twice in `entries` → those entries are `ambiguous`, excluded.
- Empty `entries` → race exists, results `[]`.
- `ring_replaced` with `old_ring == new_ring` → stored, no effect.
- A `race` resent with different content → first version wins (`conflict_ignored`).
  The brief has the club send `race` once, "before the start"; there is no version field
  to order corrections by, and "last received wins" would make results depend on
  delivery order (anti-goal).

### 5.2 Results — `GET /races/{race_id}/results`

- Unknown `race_id` (no `race` event received) → `404`.
- Otherwise `200` with `[{ "ring": string, "speed_m_per_min": number }]`:
  only birds from `entries` that finished with a determinable time; `ring` exactly as in
  `entries`; sorted by exact (unrounded) speed desc, exact ties by `ring` asc — the brief
  says "from the fastest", so birds whose speeds round to the same value keep their true
  order (an exact tie means equal to 15 significant digits, so floating-point noise from
  decimal distances does not decide order); speed rounded to 2 decimals half-up only for output (decimal-safe rounding, not
  `toFixed`). No other fields.
- Results reflect all events received so far; they change as late events arrive
  (eventual correctness — ADR-0002).

### 5.3 Diagnostics — `GET /races/{race_id}/report` (should-have)

Explains the result for humans and reviewers: per entry — status (`finished`,
`pending_clock_check`, `not_arrived`, `ambiguous`, `invalid_entry`), raw and corrected arrival time,
timer used, ring actually read, applied clock offset. Not part of the protocol.

## 6. Domain rules (the core)

### 6.1 Bird identity across ring replacements (ADR-0005)

- `ring_replaced` events build an undirected graph of rings; a connected component =
  one bird. Chains (A→B→C) and late delivery are handled naturally because the graph
  is rebuilt on every read.
- An arrival matches an entry if the arrival's `ring` is in the same component as the
  entry's ring.
- If `ring_replaced` never arrives, an arrival read under the new ring cannot be tied
  to the bird; that bird does not appear in results. Known, documented limitation.
- If one component contains more than one entry of the same race, those entries are
  `ambiguous` and excluded (reported in §5.3).

### 6.2 Timer → loft mapping (ADR-0003)

The protocol does not link `timer_id` to `loft_id`, but the brief defines the finish as
the first entry **into the bird's own loft**. A raced bird may drop into a neighbour's
loft first, and that must not count. We resolve each timer's loft in tiers, computed on
read from all stored events (so order-independent in the final state):

1. **Explicit:** `timer_id` equals a `loft_id` key of the race's `distances_m` → that loft.
2. **Inferred:** otherwise, count for each loft the distinct (race, bird) pairs this timer
   recorded among *entered* birds across all races (ring → entry → `loft_id`); repeated
   entries of one bird in one race count once. A unique maximum wins. On a tie, drop the
   tied lofts that are already the unique-maximum loft of another timer (one timer per loft
   is the normal case); if exactly one tied loft remains, it wins. Single pass, no iteration.
3. **Unknown:** otherwise the timer's loft is unknown.

Matching rule: an arrival counts for an entry only if its timer's loft equals the entry's
`loft_id`, **or** the timer's loft is unknown (fallback to ring-only matching).
Distance always comes from the entry's `loft_id`. This way a mismatch between our
guess and their identifiers degrades to ring-only matching instead of erasing results.
The report (§5.3) shows the resolved loft and tier for each timer.

### 6.3 Clock correction (ADR-0004)

Per timer, order its events by `seq` (not by delivery order). `power_on` events split
the timer's history into segments:

- Segment 0 (before the first `power_on`): clock is correct, offset = 0.
- Segment k ≥ 1 (after the k-th `power_on`): offset is unknown until a `clock_check`
  with seq inside that segment is received; offset = `true_time − clock`.
  For an arrival use the nearest `clock_check` in the same segment by seq (preceding
  preferred, else following). With a correct-rate clock, all checks in a segment agree;
  disagreement is a tamper signal (§7).
- Arrival with an unknown offset → its true time is **unknown** (not guessed).

`corrected_time = clock + offset`.

### 6.4 Which arrival counts

For each entry (ring R, loft L):
1. Candidates: `arrival` events with `race_id` = this race, ring in component(R), from
   timers whose resolved loft is L or unknown (§6.2).
2. **Bounding unknown times.** Within a timer, seq order is real-time order, and some events
   have a known true time: arrivals with a known offset and every `clock_check` (its
   `true_time`). For a candidate with unknown time at seq s: *upper bound* = smallest known
   true time among the timer's events with seq > s; *lower bound* = largest known true time
   among events with seq < s. Such a candidate is **irrelevant** if its upper bound
   `<= release_at` (it happened before release) or if its lower bound `>=` the bird's best
   known finish (it happened later). Otherwise it is **blocking**.
3. Per timer, walk candidates in `seq` order: skip known times `<= release_at` and irrelevant
   unknowns; the first known time `> release_at` is that timer's finish, unless a blocking
   unknown candidate precedes it → that timer is `pending_clock_check`.
   Across eligible timers: take the earliest known finish; the bird is
   `pending_clock_check` if any eligible timer still has a blocking unknown candidate
   (re-evaluated against the best known finish across timers).
4. Pending birds are excluded from results until the missing `clock_check` arrives.
5. Arrivals at or before `release_at`, repeated entries, and rings not in `entries`
   are ignored.

### 6.5 Speed

`speed_m_per_min = distances_m[L] * 60000 / (finish − release_at in ms)`, rounded to
2 decimals half-up. Timestamps at ms precision. A non-finite speed (absurd distance) makes the
entry `invalid_entry` instead of failing the race.

### 6.6 Known limitation: events not yet delivered

Results are guaranteed correct once all of a scenario's events are delivered (the
grader compares against known final answers). Until then they are the best answer from
what has arrived.

If a timer's `power_on` has not yet been delivered (silent timer), its later arrivals
look like segment 0 and get offset 0. When the `power_on` arrives the result corrects
itself. We do not infer missing events from `seq` gaps because the protocol does not
promise contiguous seq. Documented in ADR-0004.

## 7. Dispute: is a loft's clock cheating? (ADR-0007)

`GET /timers/{timer_id}/integrity` → verdict `ok | suspicious` plus findings:
- **Drift without outage**: a `clock_check` in segment 0 with
  `|true_time − clock| > tolerance` — the protocol says the clock is correct until the
  first outage, so this means the clock was set by hand.
- **Inconsistent checks**: two `clock_check`s in the same segment imply different
  offsets beyond tolerance — the clock was adjusted between them.
- **Clock went backwards**: within a segment, `clock` decreases as `seq` increases.

Tolerance: 2 s, configurable (`CLOCK_TOLERANCE_MS`; a value that is not a finite number ≥ 0
stops the app at startup with a clear error). Results are **not** altered by
integrity findings: before the first outage we keep offset 0 exactly as the brief states
("до першого вимкнення світла він показує правильний час"); a deviating check proves
the clock was touched at *some* point but not that it was wrong during the race. The
club decides; the evidence is in the integrity report. Also listed per race:
`GET /races/{race_id}/report` marks finishes recorded by suspicious timers.
Unknown timer (no `power_on`, `clock_check` or `arrival` with that `timer_id`) → `404`
`{"message":"timer not found"}`. `GET /timers` → `[{timerId, verdict}]` sorted by `timerId`.
In the report each `finish` carries `timerSuspicious: boolean`. Findings are sorted by
`seq`, then `code`; the verdict is `suspicious` iff there is at least one finding.
A `clock_check` is compared with every earlier check of its segment (at most one
`inconsistent_checks` finding per check), so slow cumulative drift is caught too; in segment 0
a deviating check may therefore also surface as `inconsistent_checks` on a later honest check —
deliberate: both are evidence, the club reads the details.

## 8. Timer simulator

Separate compose service, same image, entrypoint `simulator`. Generates a season of
races with ground truth and sends events via the public protocol with real-world
nastiness: duplicate sends and retries on non-2xx/timeouts, shuffled delivery,
timers silent then bursting, power outage → `power_on` → later `clock_check`,
arrivals before release, repeated entries, non-entered birds, ring replacement
reported late or never, a race event sent after arrivals, and one deliberately
tampered timer.

- Deterministic with `SIM_SEED`; race timestamps are synthetic, delivery of one race is spread
  over `SIM_RACE_INTERVAL_S` (default 60 s); loops races while running.
- Interrupted races are re-delivered: before a race is sent, its full event list is written to a
  durable per-race outbox (`SIM_OUT_DIR/.outbox-<race_id>.json`); on restart every race that has an
  outbox whose result file is not complete (no `complete: true`) is re-sent in full (repeats are idempotent duplicates), then
  marked complete, like a real timer that retries until every event is acknowledged.
- Restart-safe: data persists across `down`/`up`, so every run uses a fresh run id in
  `race_id`s and continues timer `seq` from a monotonic base (e.g. derived from run start
  time). A restart therefore never produces idempotency conflicts with earlier runs.
- Simulator ids are namespaced: every timer and loft id is `sim-loft-01..06` (races `sim-…`,
  rings carry the run id), so simulator data never influences a grader's data. Loft inference
  (§6.2) counts arrivals across all stored races, so a simulator timer sharing a grader's timer id
  (e.g. `loft-01`) could flip that timer's inferred loft and zero the grader's results.
- Timers persist across races and runs, so clock state must not leak between races:
  `sim-loft-01..03` get a `power_on` + honest `clock_check` at the start of every race (plus the
  mid-race outage); `sim-loft-04..06` never lose power and host the tamper (+7 min, then a
  `clock_check` in segment 0, then the clock is set right again before the next race).
- Writes the **ground-truth expected results** (computed from its own generation model,
  not from the app's domain code) to a shared volume / logs, so
  `scripts/verify.sh` can compare app results to an independent oracle.

## 9. Persistence & operations

- Named volume for Postgres data; `docker compose down` (without `-v`) keeps data.
- App runs migrations at start, waits for DB healthcheck; simulator waits for app health
  (`GET /health`).
- App port **8080** on the host.
- Tables: `events` (raw jsonb + normalized jsonb payload + normalized columns + a single unique
  `idem_key` column holding the per-type idempotency key), `event_conflicts` (audit trail of
  conflicting resends). Indexes for loading by `type`, `race_id`, `timer_id`.

## 10. Testing & verification

| Layer | What | How it runs |
|---|---|---|
| Unit | domain: segments, offsets, ring components, arrival selection, rounding, integrity | `docker compose run --rm --build test` (Vitest) |
| Integration | ingest idempotency/conflict codes, persistence, results end-to-end through Nest + real Postgres | same, against compose `db` |
| Protocol conformance | black-box HTTP scenarios replaying each brief "fact" in hostile order | `scripts/verify.sh` against running stack |
| Oracle | simulator ground truth vs `GET /results` | `scripts/verify.sh` |
| Release | fresh clone → `docker compose up` → smoke → `down` → `up` → data still there | `scripts/clean-clone-check.sh` |

Key scenario: every domain test is also run with events permuted and duplicated — the
result must be identical (order-independence property).

## 11. AI-agent workflow (part of the deliverable)

- `CLAUDE.md` — project rules for agents (spec-first, domain purity, test commands).
- `.claude/agents/`: `spec-reviewer`, `code-reviewer`, `test-engineer`,
  `protocol-conformance`, `release-verifier`.
- Implementation: each plan task executed by a separate implementer subagent, then
  reviewed by spec-reviewer and code-reviewer agents before the next task.
- `docs/ai-workflow.md` — how agents were used, prompts, what was caught, what was
  corrected by a human.
- `docs/specs/` (this spec + plan), `docs/adr/` (decisions).

## 12. Deliverables in the repository

README (what / run / test / decisions / AI usage / what's missing), `docker-compose.yml`,
`Dockerfile`, source, tests, scripts, specs, ADRs, agent definitions. Unsquashed history.

## 13. Left to the builder

File/module naming inside the layout above, exact validation error format, log format,
simulator's generation parameters, index details, report JSON shape.
