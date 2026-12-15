# Pigeon Race — race results service for a pigeon club

[![CI](https://github.com/iuriev/pigeon-race/actions/workflows/ci.yml/badge.svg)](https://github.com/iuriev/pigeon-race/actions/workflows/ci.yml)

Test task for a Tech Lead (AI-driven development) position. The brief, verbatim: [`docs/brief.md`](docs/brief.md).

> **Submitted version vs. changes after review.** The version submitted for review is the git tag
> [`submitted-for-review`](https://github.com/iuriev/pigeon-race/tree/submitted-for-review) (commit `400848f`).
> Everything after that tag was added **after the review feedback** on 2026-12-15: CI and the
> [Review in 5 minutes](#review-in-5-minutes) section. No application code or test changed.
> Full list: [Changes after review](#changes-after-review).

## Review in 5 minutes

*Added after review feedback (2026-12-15): the reviewer noted that 8 ADRs and 5 agent roles take long to read.*

**Run it:** `docker compose up --build -d`, then open `http://localhost:8080/` (results page) and `/docs` (Swagger).
All checks run in CI on every push ([Actions](https://github.com/iuriev/pigeon-race/actions)); locally:
`docker compose run --rm --build test` and `scripts/verify.sh`.

**Six decisions that shape the solution:**

1. **Store raw events, compute results on every read.** Order of arrival cannot matter, because nothing is derived at write time.
2. **Never reject what could become valid later.** `POST /events` is idempotent; `4xx` only for payloads that can never be valid, since timers retry forever.
3. **Clock correction by power segments.** Each `power_on` starts a new segment; its offset comes from a judge's `clock_check`. No check yet → the bird is `pending`, never guessed.
4. **Bird = chain of rings.** `ring_replaced` links rings; a late report fixes results retroactively.
5. **Timer → loft is resolved explicitly or inferred, and shown.** `/report` explains which timer and which time produced each finish.
6. **The dispute settled: "is a loft's clock tampered?"** A deviating check before any outage marks the timer `suspicious` (`/timers/{id}/integrity`); results are not altered.

**Proof that results are correct:** 29 hand-computed scenarios (each also replayed shuffled and duplicated) and
a built-in simulator that knows the true answer for every race it generates; `verify.sh` compares the service with it.

**Optional reading:** the full ADRs ([`docs/adr/`](docs/adr/README.md)), the spec, and the AI process
([`docs/ai-workflow.md`](docs/ai-workflow.md), [`.claude/agents/`](.claude/agents/)). The rest of this README is reference.

## What it does

- Loft timers (here, a built-in simulator) send events with `POST /events`: `race`, `arrival`, `power_on`, `clock_check` and `ring_replaced`.
- `GET /races/{race_id}/results` returns the entered birds that finished, fastest first: speed = distance / (first entry into **its own** loft after release − release).
- The input is unreliable: events are retried, arrive out of order or hours late, timer clocks reset after a power outage until a judge's `clock_check`, and rings get replaced with the report arriving late or never. Results are correct once all events have arrived, whatever their order.
- Raw events are stored in PostgreSQL. Results are computed on every read by a pure domain function, so they never depend on arrival order.
- The club dispute settled here is "is a loft's clock cheating?": `GET /timers/{timer_id}/integrity`.

## Quick start (needs only Docker)

```bash
docker compose up --build -d   # detached; drop -d to follow the logs in this terminal
```

- `http://localhost:8080/`: read-only page with races, results, per-entry report and timer verdicts (refreshes every 5 s).
- `http://localhost:8080/docs`: Swagger UI. The raw OpenAPI document is at `/docs-json`.
- `http://localhost:8080/races`: list of known races (empty for about a minute until the simulator delivers its first race).

Notes:
- `APP_PORT` changes the host port, for example `APP_PORT=9090 docker compose up --build`.
- The simulator starts on its own and fills the store with races. It delivers one race about every 60 s, with duplicates, shuffling, outages, a silent timer, late and missing ring replacements and one tampered clock. The first complete race appears about a minute after start.
- Data lives in the `pgdata` volume and survives `docker compose down` / `up`. `docker compose down -v` wipes it.

## Tests and verification

The host needs only Docker. All tooling runs in containers.

| Command | What it runs | Time (measured on an Apple Silicon laptop, warm Docker cache) |
|---|---|---|
| `docker compose run --rm --build test` (`make test`) | ESLint, `tsc --noEmit`, 385 unit tests (Vitest, incl. 29 scenario fixtures under permutation + duplication), 92 integration tests against real Postgres | ~12 s, plus a few minutes for the first image build |
| `scripts/verify.sh` (`make verify`) | End to end against the running stack: all 29 scenario fixtures over HTTP (shuffled, re-sent, prefixed ids), the simulator oracle (every complete simulated race must equal the simulator's own expected results) and the clock-integrity checks (the tampered timer is `suspicious`, the honest outage timers are not). Its fixture races stay in the store and show up in `/races` next to the `sim-` races; `docker compose down -v` resets. | ~1–2 min, mostly waiting for the first simulated race |
| `scripts/clean-clone-check.sh` (`make clean-check`) | Clones `HEAD` into a temp dir under its own compose project on a free port, runs `verify.sh` there, then `down` / `up` and checks that a race's results survived. Also needs `git`. | ~1.5–2 min (95 s in the last run) |

Always pass `--build` to `docker compose run … test`. Without it Compose reuses a stale test image and runs old code.

## API

The examples use `curl`, so they need curl on the host. Without curl, open `http://localhost:8080/docs` and use Swagger's "Try it out" on the same endpoints and example bodies. Ids in the examples are `demo-…`, so they do not mix with the simulator's `sim-…` ids. Paste the command blocks in order; each is followed by the output it printed on a fresh database. The blocks work in bash and zsh.

### `POST /events`

One JSON event per request. Status codes ([ADR-0006](docs/adr/0006-idempotency-and-status-codes.md)):

| Response | When |
|---|---|
| `201 {"status":"accepted"}` | new event stored |
| `200 {"status":"duplicate"}` | same idempotency key, same normalized payload (a retry) |
| `200 {"status":"conflict_ignored"}` | same key, different payload: the first version is kept, the conflict is recorded |
| `400 {"message":"invalid event","errors":[…]}` | can never become valid: unknown `type`, required field missing or of the wrong type, unparseable timestamp. A body that is not JSON also gets `400`, with the framework's parse error as the message |

Idempotency keys: `race` → `race_id`; `arrival` / `power_on` / `clock_check` → (`timer_id`, `seq`); `ring_replaced` → (`old_ring`, `new_ring`). Events that refer to an unknown race, ring or timer are accepted (`2xx`); later events can make them meaningful. An `arrival` whose `race_id` is null, `""` or missing (a bird not entered in any race) is accepted too; it is never a finish. Timestamps may use a space instead of `T`.

A helper that prints the body and the status code:

```bash
post() { curl -s -w ' [%{http_code}]\n' -X POST localhost:8080/events -H 'Content-Type: application/json' -d "$1"; }
```

A race with two birds in two lofts. DEMO-0001 enters its loft 25 min after release, and its timer's clock is correct because there was no outage. Loft b's timer loses power: its clock resets to 2000-01-01, and it then records the second bird under a new ring, DEMO-0009. The owner reports the ring replacement later:

```bash
post '{"type":"race","race_id":"demo-race-1","release_at":"2026-06-01T06:00:00Z","entries":[{"ring":"DEMO-0001","loft_id":"demo-loft-a"},{"ring":"DEMO-0002","loft_id":"demo-loft-b"}],"distances_m":{"demo-loft-a":30000,"demo-loft-b":25000}}'
post '{"type":"arrival","timer_id":"demo-loft-a","seq":1,"race_id":"demo-race-1","ring":"DEMO-0001","clock":"2026-06-01T06:25:00Z"}'
post '{"type":"power_on","timer_id":"demo-loft-b","seq":1,"clock":"2000-01-01T00:00:00Z"}'
post '{"type":"arrival","timer_id":"demo-loft-b","seq":2,"race_id":"demo-race-1","ring":"DEMO-0009","clock":"2000-01-01T00:20:00Z"}'
post '{"type":"ring_replaced","old_ring":"DEMO-0002","new_ring":"DEMO-0009"}'
curl -s localhost:8080/races/demo-race-1/results; echo
```

```text
{"status":"accepted"} [201]     (x5)
[{"ring":"DEMO-0001","speed_m_per_min":1200}]
```

DEMO-0002 is missing because its arrival time is unknown until a judge checks the reset clock; `/report` shows it as `pending_clock_check`. The judge's `clock_check` gives offset = `true_time − clock`, so the arrival is at 06:30 and the speed is 25000 m / 30 min:

```bash
post '{"type":"clock_check","timer_id":"demo-loft-b","seq":3,"clock":"2000-01-01T00:30:00Z","true_time":"2026-06-01T06:40:00Z"}'
curl -s localhost:8080/races/demo-race-1/results; echo
```

```text
{"status":"accepted"} [201]
[{"ring":"DEMO-0001","speed_m_per_min":1200},{"ring":"DEMO-0002","speed_m_per_min":833.33}]
```

A retry, a conflicting resend of the same `(timer_id, seq)` and an event missing its fields:

```bash
post '{"type":"arrival","timer_id":"demo-loft-a","seq":1,"race_id":"demo-race-1","ring":"DEMO-0001","clock":"2026-06-01T06:25:00Z"}'
post '{"type":"arrival","timer_id":"demo-loft-a","seq":1,"race_id":"demo-race-1","ring":"DEMO-0001","clock":"2026-06-01T06:26:00Z"}'
post '{"type":"arrival","timer_id":"demo-loft-a","seq":2}'
```

```text
{"status":"duplicate"} [200]
{"status":"conflict_ignored"} [200]
{"message":"invalid event","errors":["ring must be a string", …,"clock must be a real calendar date"]} [400]
```

### Results, report, timers

| Endpoint | Returns |
|---|---|
| `GET /races/{race_id}/results` | exactly `[{"ring","speed_m_per_min"}]`, fastest first. `ring` is the ring from `entries`, speed in m/min rounded half-up to 2 decimals. Unknown race → `404 {"message":"race not found"}` |
| `GET /races/{race_id}/report` | why: per entry `status` (`finished`, `pending_clock_check`, `not_arrived`, `ambiguous`, `invalid_entry`), the finish used (timer, seq, ring read, raw clock, corrected time, offset, loft tier, `timerSuspicious`) and the resolved loft per timer |
| `GET /races` | `[{"raceId","releaseAt"}]` |
| `GET /timers` | `[{"timerId","verdict"}]`, verdict `ok` or `suspicious` |
| `GET /timers/{timer_id}/integrity` | verdict and findings: `check_deviation_before_outage`, `inconsistent_checks`, `clock_went_backwards`. Unknown timer → `404` |
| `GET /health` | `{"status":"ok"}` |

A tamper: loft a's timer never lost power, so its clock must be correct, but a judge finds it 7 min fast:

```bash
curl -s localhost:8080/races/demo-race-1/report; echo
post '{"type":"clock_check","timer_id":"demo-loft-a","seq":3,"clock":"2026-06-01T07:00:00Z","true_time":"2026-06-01T06:53:00Z"}'
curl -s localhost:8080/timers; echo
curl -s localhost:8080/timers/demo-loft-a/integrity; echo
```

```text
{"raceId":"demo-race-1","releaseAt":"2026-06-01T06:00:00.000Z","entries":[…],"timers":[…]}
{"status":"accepted"} [201]
[{"timerId":"demo-loft-a","verdict":"suspicious"},{"timerId":"demo-loft-b","verdict":"ok"}]
{"timerId":"demo-loft-a","verdict":"suspicious","findings":[{"code":"check_deviation_before_outage","seq":3,"detail":"Clock check before any power outage deviates from true time by 420000 ms (tolerance 2000 ms)."}]}
```

Results do not change because of the tamper finding. The brief says the clock is correct before the first outage, so integrity findings are evidence for the club and never alter results ([ADR-0007](docs/adr/0007-clock-integrity-dispute.md)).

## Architecture

```
 simulator (own container)                         reviewer / grader
   │  POST /events, retries until 2xx                  │ GET …
   ▼                                                   ▼
 EventsController ─► EventValidationPipe        RacesController / TimersController
   │                 (class-validator, 400 only       │
   │                  for never-valid payloads)       │  RaceContextRepository: snapshot load
   ▼                                                  │  of the race + all timer events + rings
 EventStore ── INSERT … ON CONFLICT DO NOTHING ──►  PostgreSQL `events` (raw + normalized jsonb,
   201 accepted / 200 duplicate / conflict_ignored    unique idempotency key)
                                                      │
                                                      ▼
                                  src/domain (pure, no I/O): rings → loft resolution →
                                  clock segments/offsets → arrival selection → speed
                                                      │
                                     results / report / integrity (computed on read)
```

| Path | Contents |
|---|---|
| `src/protocol/` | Event DTOs (class-validator), parsing, normalization, idempotency keys; shared by the app and the simulator |
| `src/events/` | `POST /events`: validation pipe, idempotent event store |
| `src/db/` | TypeORM entities and migrations (run on start) |
| `src/domain/` | Pure logic: `rings.ts` (ring identity), `lofts.ts` (timer → loft), `clock.ts` (outage segments, offsets), `race-report.ts` (arrival selection, results), `integrity.ts` (the dispute), `rounding.ts` |
| `src/races/`, `src/timers/` | Read endpoints; load events, call the domain |
| `src/simulator/` | Timer simulator and ground-truth oracle. Must not import `src/domain` ([ADR-0008](docs/adr/0008-simulator-as-oracle.md)) |
| `src/tools/` | Black-box checks run by `scripts/verify.sh` in the `verify` container (conformance, oracle, integrity, persistence) |
| `src/ui/` | The read-only page |
| `test/scenarios/` | 29 JSON scenario fixtures with hand-computed expected results (15 written from the spec, 13 adversarial, 1 from the final review) |
| `test/integration/` | HTTP + Postgres integration tests |

## Key decisions

| ADR | Decision |
|---|---|
| [0001](docs/adr/0001-stack.md) | TypeScript, NestJS 12, class-validator, TypeORM, PostgreSQL 16, Vitest, `node:24-alpine`: the team's daily stack, multi-arch, Docker only |
| [0002](docs/adr/0002-event-store-compute-on-read.md) | Store raw events, compute results on read: no derived state, order independence by construction |
| [0003](docs/adr/0003-timer-loft-mapping.md) | Timer → loft is resolved explicitly, inferred, or left unknown. A wrong guess degrades to ring-only matching, never to empty results |
| [0004](docs/adr/0004-clock-correction.md) | Clock correction by `power_on` segments in `seq` order. Unknown offset → the bird is pending, never guessed |
| [0005](docs/adr/0005-ring-identity.md) | Bird identity = connected component of `ring_replaced` edges; late reports self-heal |
| [0006](docs/adr/0006-idempotency-and-status-codes.md) | Idempotency keys per event type. `4xx` only for payloads that can never become valid, because senders retry forever |
| [0007](docs/adr/0007-clock-integrity-dispute.md) | The dispute settled: "is a loft's clock cheating?". The evidence is reported; results are not altered |
| [0008](docs/adr/0008-simulator-as-oracle.md) | The simulator generates ground truth independently of `src/domain` and acts as a test oracle |

## Documentation map

- [`docs/brief.md`](docs/brief.md): the original brief, verbatim (Ukrainian).
- [`docs/specs/001-race-results/spec.md`](docs/specs/001-race-results/spec.md): the spec, i.e. how the brief is interpreted.
- [`docs/assumptions.md`](docs/assumptions.md): every assumption, one line each, linked to where it is recorded.
- [`docs/adr/`](docs/adr/README.md): decision records.
- [`docs/specs/001-race-results/plan.md`](docs/specs/001-race-results/plan.md): the 12-task implementation plan.
- [`docs/specs/001-race-results/traceability.md`](docs/specs/001-race-results/traceability.md): brief requirement → spec → task → test that proves it.
- [`docs/ai-workflow.md`](docs/ai-workflow.md): how the AI agents were used, what the reviewers caught, what humans decided.
- [`CLAUDE.md`](CLAUDE.md) and [`.claude/agents/`](.claude/agents/): the instructions the agents worked under.

## What is missing / next steps

- **Performance is unmeasured end to end.** Every results, report or integrity read loads every timer event and ring replacement in the table, because loft inference (ADR-0003) needs other timers' data. That is fine for a club season. The domain computation alone took ~0.3 s for 80k events when measured once during review, but HTTP + DB latency under a full season was never measured. The scaling path is ADR-0002 option C (a cache invalidated per race/timer).
- **Race ids `.` and `..` cannot be queried over HTTP**: clients normalize them out of the URL. Such races are stored, but their results are unreachable.
- **Grader identifiers may defeat loft inference.** If a timer recorded only foreign birds, its loft is inferred wrongly (accepted risk, visible in `/report`). If a `ring_replaced` never arrives, that bird is absent from results; nothing can link it.
- **Before a late `power_on` is delivered**, the later arrivals of that timer are read with offset 0. Results self-correct when it arrives. Missing events are not inferred from `seq` gaps.
- **Small test gaps that were parked:** no integration test for an oversized body (the limit is 10 MB); no sender-timeout test and no single-seed chaos test in the simulator; the stored-event mapper (`src/races/event-mapper.ts`) duplicates the fixture loader's mapping, and only the HTTP-vs-expected integration test guards it.
- **Cleanup not done:** the page keeps showing the old tables when switching to a race fails.
- **Not done at all:** authentication, multi-club tenancy, the other disputes (bird reliability, lost birds, weather), real-time push. The UI is a minimal read-only page.
- **Reviews:** the Task 10b review (Docker-only verification) came back clean. The final whole-branch review found a simulator/grader id collision, a `400` for arrivals without a race, missing config validation, spec drift and formatting; all of it was fixed in the final wave (see [`docs/ai-workflow.md`](docs/ai-workflow.md#6-final-whole-branch-review)).
- **Release check:** the `release-verifier` agent cloned the final commit and followed only this README (warm cache, arm64): `up` 11 s, tests 14 s, `verify.sh` 10 s, data survived `down`/`up`. The multi-arch claim rests on official multi-arch base images and no native addons; it was built and run only on Apple Silicon (arm64), not on amd64.

Time spent: about 3 h 45 min wall clock (brief analysis, questions, spec, ADRs and plan ≈ 35 min; implementation of 12 tasks with per-task reviews, the final whole-branch review, its fix wave and release checks ≈ 3 h 10 min). Most of that time agents worked unattended; the human time went into the decisions listed in [`docs/ai-workflow.md`](docs/ai-workflow.md).

## Changes after review

The submitted version is tag `submitted-for-review` (`400848f`). These changes were made afterwards, in response to the
review feedback received on 2026-12-15, and are kept in separate commits marked "after review feedback":

| Feedback | Change |
|---|---|
| "A short overview of the key decisions in the README would make review much easier." | [Review in 5 minutes](#review-in-5-minutes) section at the top of this README. |
| "CI should run the checks that are now run manually." | GitHub Actions workflow [`.github/workflows/ci.yml`](.github/workflows/ci.yml): `test` job (lint, typecheck, unit and integration tests) and `e2e` job (`scripts/clean-clone-check.sh`: fresh clone, `verify.sh`, persistence across `down`/`up`), on every push and pull request. |

Diff against the submitted version: [`submitted-for-review...main`](https://github.com/iuriev/pigeon-race/compare/submitted-for-review...main).
