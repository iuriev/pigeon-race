# Traceability: brief → spec → plan → proof

Every requirement and fact of [`docs/brief.md`](../../brief.md) mapped to where it is specified,
which plan task implements it, and what proves it. Reviewers (human and agents) check this table
before a task is accepted.

## Mandatory requirements

| # | Brief | Spec | Task | Proof |
|---|---|---|---|---|
| M1 | `docker compose up` starts app, DB as separate service, timer simulator sending events while app runs | §3, §8, §9 | 1, 9, 10 | `scripts/verify.sh` (host needs only Docker: `up -d --build --wait` on the app healthcheck, waits for a complete simulated race, oracle compares every complete race, honest outage timers `sim-loft-01..03` must not stay suspicious), `scripts/clean-clone-check.sh` (same from a fresh clone of HEAD); races interrupted by `down` are re-delivered from the simulator's durable outbox on restart (spec §8, `src/simulator/outbox.spec.ts`) |
| M2 | App accepts events and returns results per protocol; simulator uses the same protocol | §5 | 3, 7, 9 | `events.int-spec.ts`; `results.int-spec.ts` (all 29 scenario fixtures POSTed over HTTP, shuffled and re-sent, results deep-equal `expected`; unknown race → 404); `src/tools/conformance.ts` (all fixtures against the running app over HTTP, prefixed ids, shuffled + re-sent); `src/tools/verify-oracle.ts` (every complete simulated race's results deep-equal the simulator's `expected`), both run by `scripts/verify.sh` |
| M3 | Data persists across `docker compose down` + `up` | §9 | 1, 10 | `scripts/clean-clone-check.sh` (down/up step: a complete race seen before `down` returns non-empty results deep-equal to its `expected` after `up -d`) |
| M4 | amd64 and arm64 | §3 (multi-arch images, no native addons) | 1 | official multi-arch images; build on Apple Silicon |
| M5 | Local, free images, no cloud/keys/paid services | §3 | 1 | `docker-compose.yml` review |
| U1 | (own decision) API docs and read-only page | §5 | 11 | `docs.int-spec.ts`: `/docs` HTML, `/docs-json` lists every path and the five event examples (each example is accepted by `POST /events`), `GET /` contains `<title>Pigeon Race</title>`; curl of `/` and `/docs` against the runtime image |

## Protocol

| # | Brief | Spec | Task | Proof |
|---|---|---|---|---|
| P1 | `POST /events`, one JSON event per request, 2xx = accepted | §5.1, ADR-0006 | 3 | `events.int-spec.ts` |
| P2 | `race {race_id, release_at, entries[{ring, loft_id}], distances_m}` | §5.1 | 2, 3 | `normalize.spec.ts` |
| P3 | `arrival {timer_id, seq, race_id, ring, clock}` | §5.1 | 2 | `normalize.spec.ts`; `race_id` null, `""` or missing (bird not entered in a race) accepted as one race-less payload: `parse-event.spec.ts`, `normalize.spec.ts`, `lofts.spec.ts`, `events.int-spec.ts`, scenario `29-arrival-without-race-bounds` |
| P4 | `power_on {timer_id, seq, clock}` | §5.1 | 2 | `normalize.spec.ts` |
| P5 | `clock_check {timer_id, seq, clock, true_time}` | §5.1 | 2 | `normalize.spec.ts` |
| P6 | `ring_replaced {old_ring, new_ring}` | §5.1 | 2 | `normalize.spec.ts` |
| P7 | `GET /races/{race_id}/results` → birds from `entries` that finished, fastest first, `[{"ring","speed_m_per_min"}]` | §5.2 | 5, 7 | `race-report.spec.ts`, `results.int-spec.ts` (every fixture over HTTP; 404 `{"message":"race not found"}`; URL-encoded ids with space, slash, trailing space), `event-mapper.spec.ts` (stored payloads → same domain input as the scenario harness), scenario `20-rounded-tie-order` (order by exact speed) |
| P8 | `ring` is the number from `entries` | §5.2, §6.1 | 5 | scenarios `09-ring-replaced-chain-late`, `28-ids-verbatim` |
| P9 | Speed in m/min, rounded to 2 decimals | §5.2, §6.5 | 4 | `rounding.spec.ts`, scenario `01-basic` (1000.125 → 1000.13), `14-timestamp-formats` (ms precision), `19-rounding-half-up` |

## Facts the implementation must handle

| # | Brief fact | Spec | Task | Proof |
|---|---|---|---|---|
| F1 | ISO 8601 UTC timestamps; `clock` is the timer's own reading | §5.1, §6.3 | 2, 4 | `parseInstant` tests (incl. the RFC 3339 space separator, also a duplicate in `events.int-spec.ts`), scenarios `14-timestamp-formats`, `18-release-boundary-ms` |
| F2 | Retries → same event several times | §5.1, ADR-0006 | 3, 6 | store-level dedup: `test/integration/events.int-spec.ts` (duplicate / conflict codes), end to end in `test/integration/results.int-spec.ts` (each fixture re-sent through `POST /events` before `GET` results); scenarios `02-duplicates`, `16` and the permutation property (`test/scenarios/scenarios.spec.ts`) only show that parsing and the idempotency key are stable for re-sent copies |
| F3 | Arbitrary order; timer silent for hours then sends everything | ADR-0002, §6.3 | 6, 9 | permutation property, scenarios `03-race-event-last`, `16`, `17`, `22-silent-timer-burst-inferred`, simulator burst |
| F4 | `seq` increases per timer; `timer_id`+`seq` unique | §5.1, §6.3 | 3, 4 | conflict test, clock tests, scenarios `06`, `08`, `16` (seq 0, multi-digit seqs), `17` under the permutation property |
| F5 | Timer records every entry: before release, after, repeats, non-entered birds | §5.1, §6.4 | 5 | scenarios `04`, `05`, `18`, `25-unknown-bound-boundaries`, `29-arrival-without-race-bounds` (race-less arrival is a known-time bound) |
| F6 | Clock correct rate; correct time until first outage | §6.3, ADR-0004 | 4 | clock tests (segment 0), scenario `21-segment0-deviating-check` |
| F7 | Outage → reset → `power_on`; later `clock_check` with true time | §6.3, ADR-0004 | 4, 5 | scenarios `06`, `07`, `08`, `16`, `17`, `25` |
| F8 | Ring lost → new ring → `ring_replaced`, maybe late or never; never during a race | §6.1, ADR-0005 | 4, 5 | scenarios `09`, `10`, `23-ring-links-drive-inference`, `24-ring-merge-ambiguous` |
| F9 | `entries` holds the ring the bird was registered with | §6.1 | 5 | scenarios `09`, `24` |
| F10 | Flight time = release → first entry into **its own** loft after release | §6.2, §6.4, ADR-0003 | 5 | scenarios `11`, `12`, `22`, `23`, `26-simultaneous-races-per-race-loft`, `27-timer-named-other-race-loft` |
| F11 | Speed = distance / flight time; fastest wins | §6.5, §5.2 | 5 | scenarios `01-basic`, `15-two-races-same-birds`, `20-rounded-tie-order` |

## Conditions and evaluation

| # | Brief | Where |
|---|---|---|
| C1 | At least one dispute settled well | Clock cheating — spec §7, ADR-0007, Task 8: `src/domain/integrity.ts` (unit `src/domain/integrity.spec.ts`), `GET /timers/{timer_id}/integrity` and `GET /timers` (`test/integration/integrity.int-spec.ts`, incl. fixture `21` results unchanged), `timerSuspicious` in `/report` (`src/domain/race-report.spec.ts`); end to end `scripts/verify.sh` via `src/tools/verify-integrity.ts` in the `verify` container (unit `verify-integrity.spec.ts`; simulator's tampered timer in `sim-loft-04..06` is `suspicious` with `check_deviation_before_outage`; honest outage timers `sim-loft-01..03` are not, polled to a timeout) |
| C2 | Simulator behaviour is ours to design | Spec §8, ADR-0008, Task 9: `src/simulator/` (`model.spec.ts`: an independent replay of the season's events reproduces the oracle's `expected`, also across two runs and with the tamper check removed; `oracle` half-up rounding incl. 1000.005 → 1000.01; `chaos.spec.ts`: every event delivered, ~15 % duplicates, late `race`, silent-timer burst; `sender.spec.ts`: retry/backoff); ids namespaced `sim-loft-01..06` (`model.spec.ts`) so simulator data never influences grader data (`results.int-spec.ts`: a grader timer `loft-01` keeps its results next to simulator events, and the same data with shared ids would zero them) |
| C3 | Work with AI agents; leave agent instructions, tests, verification scripts in repo | `CLAUDE.md`, `.claude/agents/`, `docs/ai-workflow.md`, `scripts/` |
| C4 | Choice of language/framework/DB explained | ADR-0001 |
| C5 | Organizers don't answer questions → assumptions recorded in repo | `docs/assumptions.md`, ADRs (Task 12) |
| C6 | Graded on their failure scenario vs known answers | Order-independence (ADR-0002), scenario fixtures, black-box conformance against the running app (`src/tools/conformance.ts`) and the simulator oracle (`src/tools/verify-oracle.ts`), Task 10, via `scripts/verify.sh` |
| C7 | Reviewer: 30 min, clean machine with Docker — understand, run app and tests, see decisions and AI usage | README (Task 12), `docker compose run --rm --build test`, `scripts/verify.sh` (or `make test`, `make verify`); host prerequisites: Docker only for both (every HTTP call and JSON check runs in a container); `clean-clone-check.sh` also needs git |
| C8 | Keep commit history, no squash; verify a clean clone runs | Per-task commits; `scripts/clean-clone-check.sh` (clones HEAD under a unique compose project and an ephemeral `APP_PORT=0`, runs `verify.sh`, down/up persistence check in the `verify` container via `src/tools/verify-persistence.ts`: a race complete before `down` returns the same non-empty results after `up -d`, while the simulator re-delivers any race the `down` interrupted; cleans up) |
| C9 | Record what's missing when stopping | README "What is missing" (Task 12) |
