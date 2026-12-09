# Race Results Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Each task is implemented by a fresh implementer subagent and gated by the `spec-reviewer` and `code-reviewer` agents (`.claude/agents/`). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A dockerized NestJS service that ingests pigeon-timer events (`POST /events`) and serves correct race results (`GET /races/{race_id}/results`) under hostile delivery, plus a timer simulator, a clock-integrity report, and verification tooling.

**Architecture:** Raw events are stored idempotently in PostgreSQL; results are computed on read by pure domain functions in `src/domain/` (no Nest, no DB). Nest modules are thin adapters. A simulator service generates races with ground truth and delivers them with the brief's failure modes; an oracle script compares.

**Tech Stack:** Node 24 LTS (`node:24-alpine`), TypeScript (strict), NestJS 12 (ESM), class-validator + class-transformer, TypeORM 1.x (`@nestjs/typeorm`, `pg`), PostgreSQL 16 (`postgres:16-alpine`), Vitest, `@nestjs/swagger`.

**Spec:** `docs/specs/001-race-results/spec.md` and ADRs in `docs/adr/`. Read both before any task.

> **Note (historical plan):** this plan predates the `--build` rule. Wherever it says `docker compose run --rm test`, run `docker compose run --rm --build test` instead; without `--build` Compose reuses a stale test image. The current commands are in [`CLAUDE.md`](../../../CLAUDE.md). Ids such as `loft-01..06` for the simulator are also historical: the simulator now uses `sim-loft-01..06` (spec §8).

## Global Constraints

- Everything runs with Docker only: `docker compose up` (app + db + simulator); tests via `docker compose run --rm test`. No local Node required for the reviewer.
- Free, multi-arch images only: `node:24-alpine`, `postgres:16-alpine`. No native npm addons.
- App listens on container port 8080, published as host `8080`. `GET /health` → `200 {"status":"ok"}`.
- Postgres data in named volume `pgdata`; `docker compose down` (no `-v`) keeps data.
- `src/domain/**` imports nothing from Nest, TypeORM, `pg`, `src/db` or `src/protocol`. Pure functions, instants as `number` (epoch ms UTC).
- `POST /events` returns `4xx` only for structurally unusable payloads (ADR-0006). Duplicates `200 {"status":"duplicate"}`, conflicts `200 {"status":"conflict_ignored"}`, new `201 {"status":"accepted"}`.
- Results body is exactly `[{"ring": string, "speed_m_per_min": number}]`, no extra fields; sorted speed desc, then ring asc; rounding half-up to 2 decimals.
- Arrival counts only if corrected time is **strictly greater** than `release_at`.
- English for all code, docs, commit messages. Conventional commit prefixes (`feat:`, `test:`, `chore:`, `docs:`).
- Every commit ends with the trailer lines given in `CLAUDE.md`.

## Review Focus

1. Timestamps without zone (`2026-06-01T07:00:00`) or with microseconds/offsets → parsed as UTC instants, never as container-local time (Task 2 test `parseInstant`).
2. Same `timer_id`+`seq` reused by a *different* event type (arrival vs clock_check) → `200 conflict_ignored`, first kept (Task 3 test).
3. Body that is not a JSON object (array, string, `null`, wrong content-type) → `400`, never `500` (Task 3 test).
4. A ring entered in two different races; an arrival tagged with race A must not finish race B (Task 5 test).
5. Distance `0`, negative, missing, or non-numeric for an entry's loft → that entry `invalid_entry`, other entries still ranked (Task 5 test).

---

## File Structure

```
package.json, tsconfig*.json, nest-cli.json, vitest.config.ts, vitest.int.config.ts, eslint.config.mjs
Dockerfile, .dockerignore, docker-compose.yml, Makefile
src/main.ts                                      # bootstrap: migrate → listen 8080, swagger
src/app.module.ts, src/config.ts
src/protocol/event.dto.ts                        # class-validator DTOs per event type
src/protocol/parse-event.ts                      # parseEvent: unknown → NormalizedEvent | errors
src/protocol/normalize.ts                        # parseInstant, normalizeEvent → NormalizedEvent
src/domain/types.ts                              # RaceDef, TimerEvent, RingReplacement, report types
src/domain/rounding.ts                           # roundHalfUp2
src/domain/rings.ts                              # buildRingIndex
src/domain/clock.ts                              # buildTimerClocks
src/domain/lofts.ts                              # inferTimerLofts, timerLoftFor
src/domain/race-report.ts                        # computeRaceReport, toResults
src/domain/integrity.ts                          # checkTimerIntegrity
src/db/event.entity.ts, src/db/event-conflict.entity.ts, src/db/data-source.ts, src/db/migrations/*.ts
src/events/events.module.ts, events.controller.ts, event-validation.pipe.ts, event-store.service.ts
src/races/races.module.ts, races.controller.ts, race-context.repository.ts
src/timers/timers.module.ts, timers.controller.ts
src/health/health.controller.ts
src/ui/ui.controller.ts, src/ui/index.html       # optional page (Task 11)
src/simulator/main.ts, model.ts, chaos.ts, sender.ts, oracle.ts
src/tools/conformance.ts, src/tools/verify-oracle.ts
test/scenarios/*.json                            # shared scenario fixtures (events + expected)
test/scenarios/load.ts                           # fixture loader used by unit + conformance
test/integration/*.int-spec.ts, test/integration/setup.ts
scripts/verify.sh, scripts/clean-clone-check.sh
```

Unit tests live next to code as `*.spec.ts`. Integration tests live in `test/integration/`.

---

### Task 1: Project scaffold, Docker, health

**Files:**
- Create: everything under "scaffold" above: `package.json`, tsconfigs, `nest-cli.json`, `vitest.config.ts`, `vitest.int.config.ts`, `eslint.config.mjs`, `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `Makefile`, `src/main.ts`, `src/app.module.ts`, `src/config.ts`, `src/health/health.controller.ts`
- Test: `src/health/health.controller.spec.ts`

**Interfaces:**
- Produces: `config` object from `src/config.ts`: `{ port: number /*8080*/, databaseUrl: string, clockToleranceMs: number /*2000*/ }` read from env `PORT`, `DATABASE_URL`, `CLOCK_TOLERANCE_MS`.
- Produces npm scripts: `build`, `start` (`node dist/main.js`), `test` (vitest unit, `src/**/*.spec.ts` + `test/scenarios/**/*.spec.ts`), `test:int` (vitest with `vitest.int.config.ts`, `test/integration/**/*.int-spec.ts`, single fork), `lint`, `typecheck` (`tsc --noEmit`), `simulator` (`node dist/simulator/main.js`).

- [ ] **Step 1:** Generate an ESM Nest 12 project in place: `npx @nestjs/cli@latest new pigeon-race --directory . --package-manager npm --skip-git --strict`, keep its Vitest + SWC setup, delete the sample `app.controller`/`app.service`. Enable `"strict": true`.
- [ ] **Step 2: Write the failing test** `health.controller.spec.ts`: `expect(new HealthController().check()).toEqual({ status: 'ok' })`.
- [ ] **Step 3:** Run `npm test` → FAIL (module not found).
- [ ] **Step 4:** Implement `HealthController` (`GET /health`). `main.ts` listens on `config.port`, `app.enableShutdownHooks()`.
- [ ] **Step 5:** Run `npm test` → PASS; `npm run lint && npm run typecheck` → clean.
- [ ] **Step 6: Docker.** Multi-stage `Dockerfile` (`node:24-alpine`): `deps` (npm ci), `build` (npm run build), `runtime` (prod deps + `dist`, `USER node`, `CMD ["node","dist/main.js"]`), and a `test` target that keeps dev deps and sources. `docker-compose.yml`:
  - `db`: `postgres:16-alpine`, env `POSTGRES_USER/PASSWORD/DB=pigeon`, volume `pgdata:/var/lib/postgresql/data`, healthcheck `pg_isready -U pigeon`.
  - `app`: build target `runtime`, `ports: ["8080:8080"]`, `DATABASE_URL=postgres://pigeon:pigeon@db:5432/pigeon`, `depends_on: db: condition: service_healthy`, healthcheck `wget -qO- http://localhost:8080/health`.
  - `test`: build target `test`, `profiles: ["test"]`, `DATABASE_URL=postgres://pigeon:pigeon@db:5432/pigeon_test`, depends on healthy db, command `sh -c "npm run lint && npm run typecheck && npm test && npm run test:int"`.
  - Simulator service is added in Task 9.
  - `Makefile`: `up`, `down`, `test`, `verify`, `clean-check` wrapping the commands above.
- [ ] **Step 7: Verify:** `docker compose up -d --build db app && curl -s localhost:8080/health` → `{"status":"ok"}`; `docker compose run --rm test` → green. `docker compose down`.
- [ ] **Step 8: Commit** `chore: scaffold NestJS app with Docker, compose and health check`.

---

### Task 2: Protocol DTOs, parsing and normalization

**Files:**
- Create: `src/protocol/event.dto.ts`, `src/protocol/parse-event.ts`, `src/protocol/normalize.ts`
- Test: `src/protocol/parse-event.spec.ts`, `src/protocol/normalize.spec.ts`

**Interfaces:**
- Produces (`event.dto.ts`): `RaceEventDto`, `RaceEntryDto`, `ArrivalEventDto`, `PowerOnEventDto`, `ClockCheckEventDto`, `RingReplacedEventDto` — class-validator/class-transformer decorated classes with snake_case properties exactly as the protocol (§5.1). Ids/rings/loft ids accept `string | number`, transformed to non-empty `string` (`@Transform` + `@IsString() @IsNotEmpty()`). `seq` accepts a non-negative integer or a numeric string (`@Transform` to number, `@IsInt() @Min(0)`). Timestamps `@IsISO8601()` (offset or none allowed). `entries`: `@IsArray() @ValidateNested({each:true}) @Type(() => RaceEntryDto)`. `distances_m`: plain object whose values are numbers (custom `@IsRecordOfNumbers()` validator; sign/zero checked later in domain). Unknown extra keys are ignored (no `forbidNonWhitelisted`).
- Produces (`parse-event.ts`): `parseEvent(body: unknown): { ok: true; event: NormalizedEvent } | { ok: false; errors: string[] }` — rejects non-objects/arrays/null; picks the DTO class by `body.type` (unknown type → error); `plainToInstance` + `validateSync`; on success returns `normalizeEvent(dto)`. Synchronous and Nest-free so the simulator and fixtures can use it.
- Produces (`normalize.ts`):
  - `parseInstant(s: string): number` — epoch ms UTC; appends `Z` when the string has no `Z`/offset; truncates sub-ms.
  - `type NormalizedEvent =`
    `| { type:'race'; raceId: string; releaseAt: number; entries: {ring:string; loftId:string}[]; distancesM: Record<string, number> }`
    `| { type:'arrival'; timerId: string; seq: number; raceId: string; ring: string; clock: number }`
    `| { type:'power_on'; timerId: string; seq: number; clock: number }`
    `| { type:'clock_check'; timerId: string; seq: number; clock: number; trueTime: number }`
    `| { type:'ring_replaced'; oldRing: string; newRing: string }`
  - `normalizeEvent(dto: EventDto): NormalizedEvent` (`EventDto` = union of the five DTO classes)
  - `idempotencyKey(e: NormalizedEvent): string` — `JSON.stringify(['race', raceId])`, `JSON.stringify(['timer', timerId, seq])` for all three timer types, `JSON.stringify(['ring', oldRing, newRing])`.
  - `canonicalJson(e: NormalizedEvent): string` — stable key order; race `entries` sorted by ring then loftId.
  - `type RawEvent = Record<string, unknown>` — wire-format event object (used by fixtures and simulator).

- [ ] **Step 1: Write failing tests:**
  - `parseInstant('2026-06-01T07:12:30Z') === Date.UTC(2026,5,1,7,12,30)`; `'2026-06-01T10:12:30+03:00'` equals the same; `'2026-06-01T07:12:30'` (no zone) equals the same; `'2026-06-01T07:12:30.123456Z'` → `...+123`.
  - `parseEvent({type:'arrival', timer_id:'T1', seq:'5', race_id:'R1', ring:'UA-26-0001', clock:'2026-06-01T07:00:00Z'})` → ok, `seq === 5`; numeric `loft_id: 7` becomes `'7'`.
  - `parseEvent` returns `ok:false` for: `[]`, `'x'`, `null`, unknown `type`, missing `ring`, `seq: -1`, `seq: 1.5`, `clock: 'yesterday'`, `distances_m: {A: 'far'}`, `entries: [{ring: 'X'}]`.
  - `idempotencyKey` is equal for an `arrival` and a `clock_check` with the same `timer_id`/`seq`.
  - `canonicalJson` of a race whose entries are given in different order is identical; of the same arrival with `...Z` and `...+00:00` clocks is identical.
- [ ] **Step 2:** `npm test -- protocol` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test -- protocol` → PASS.
- [ ] **Step 5: Commit** `feat: protocol DTOs, parsing and event normalization`.

---

### Task 3: Event store and `POST /events`

**Files:**
- Create: `src/db/event.entity.ts`, `src/db/event-conflict.entity.ts`, `src/db/data-source.ts`, `src/db/migrations/<timestamp>-init.ts`, `src/events/*`
- Modify: `src/app.module.ts`, `package.json` (scripts `migration:generate`, `migration:run` via the TypeORM CLI and `data-source.ts`)
- Test: `test/integration/setup.ts`, `test/integration/events.int-spec.ts`

**Interfaces:**
- Consumes: `parseEvent`, `idempotencyKey`, `canonicalJson` (Task 2).
- Produces (entities):
  - `EventEntity` → table `events`: `id bigserial pk`, `type text not null`, `idem_key text not null unique`, `payload jsonb not null` (the `NormalizedEvent`), `raw jsonb not null`, `race_id text null`, `timer_id text null`, `ring text null`, `received_at timestamptz default now()`; indexes on `race_id`, `timer_id`, `type`.
  - `EventConflictEntity` → table `event_conflicts`: `id bigserial pk`, `idem_key text not null`, `raw jsonb not null`, `received_at timestamptz default now()`.
- Produces: `dataSourceOptions(databaseUrl: string): DataSourceOptions` in `data-source.ts` — `type:'postgres'`, explicit `entities: [EventEntity, EventConflictEntity]`, explicit `migrations: [Init…]`, `migrationsRun: true`, `synchronize: false`; default export a `DataSource` for the CLI. `TypeOrmModule.forRootAsync` uses it.
- Produces: `EventValidationPipe` — calls `parseEvent`; on failure throws `BadRequestException({ message: 'invalid event', errors })`.
- Produces: `EventStore.ingest(event: NormalizedEvent, raw: unknown): Promise<{ status: 'accepted' | 'duplicate' | 'conflict_ignored' }>` — `createQueryBuilder().insert().into(EventEntity).values(...).orIgnore().returning(['id']).execute()`; if no row returned, load the existing payload, compare `canonicalJson`; equal → `duplicate`, else insert into `event_conflicts` and log a warning → `conflict_ignored`.
- Produces: `EventsController` `POST /events` — 201 for `accepted`, 200 otherwise (set via `@Res({ passthrough: true })` status).

- [ ] **Step 1:** `test/integration/setup.ts`: connects to the server in `DATABASE_URL`, creates the database if missing (via the `postgres` maintenance db), exposes `createTestApp(): Promise<INestApplication>` (migrations run through `migrationsRun`) and `truncateAll()`.
- [ ] **Step 2: Write failing tests** (`events.int-spec.ts`, supertest):
  - valid arrival → `201 {status:'accepted'}`; same body again → `200 {status:'duplicate'}`; same body with clock `+00:00` form → `200 duplicate`.
  - clock_check with the same `timer_id`+`seq` as an existing arrival → `200 {status:'conflict_ignored'}`; `events` still has one row with type `arrival`; `event_conflicts` has one row.
  - race with an entry whose loft has no distance → `201` (semantic issue, not rejected).
  - `400` for: body `[]`, body `"x"`, `null` body with `content-type: application/json`, invalid JSON text, unknown type, missing field. Never `500`.
  - 20 concurrent POSTs of the same event → exactly one `201`, rest `200 duplicate`, one row.
- [ ] **Step 3:** `docker compose run --rm test` → FAIL.
- [ ] **Step 4:** Implement entities, write the initial migration (generate with `npm run migration:generate` against the compose db, then review the SQL), module wiring, pipe, store, controller.
- [ ] **Step 5:** `docker compose run --rm test` → PASS.
- [ ] **Step 6: Commit** `feat: idempotent event ingestion with PostgreSQL`.

---

### Task 4: Domain primitives — rounding, rings, clocks

**Files:**
- Create: `src/domain/types.ts`, `src/domain/rounding.ts`, `src/domain/rings.ts`, `src/domain/clock.ts`
- Test: `src/domain/rounding.spec.ts`, `src/domain/rings.spec.ts`, `src/domain/clock.spec.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export interface RaceDef { raceId: string; releaseAt: number; entries: { ring: string; loftId: string }[]; distancesM: Record<string, number> }
  export type TimerEvent =
    | { type: 'arrival'; timerId: string; seq: number; raceId: string; ring: string; clock: number }
    | { type: 'power_on'; timerId: string; seq: number; clock: number }
    | { type: 'clock_check'; timerId: string; seq: number; clock: number; trueTime: number };
  export interface RingReplacement { oldRing: string; newRing: string }
  ```
  (Structurally identical to the matching `NormalizedEvent` variants; domain does not import from `src/protocol`.)
- Produces: `roundHalfUp2(x: number): number`.
- Produces: `interface RingIndex { birdOf(ring: string): string }` and `buildRingIndex(reps: RingReplacement[]): RingIndex` — union-find; `birdOf` returns a canonical representative (smallest ring string in the component, so it is order-independent); unknown rings map to themselves.
- Produces: `buildTimerClocks(events: TimerEvent[]): Map<string, TimerClock>` with
  ```ts
  interface TimerClock {
    timerId: string;
    segmentOf(seq: number): number;                 // 0 before first power_on; k after k-th
    offsetFor(seq: number): number | null;          // ms; 0 in segment 0; null if no check in segment
    trueTime(seq: number, clock: number): number | null; // clock + offset, or null
  }
  ```
  A `power_on` with seq `s` starts segment k for seqs `>= s`. Segment-k offset for an event at `seq`: the `clock_check` in the same segment with the greatest seq `< seq`; if none, the one with the smallest seq `> seq`; `trueTime - clock` of that check. Checks in segment 0 are ignored for offsets.

- [ ] **Step 1: Write failing tests:**
  - rounding: `roundHalfUp2(2.675) === 2.68`, `(1.005) === 1.01`, `(100000/81) === 1234.57`, `(1000) === 1000`, `(910.004999) === 910`.
  - rings: chain A→B, B→C delivered in any order → `birdOf('A') === birdOf('C')`; unrelated D separate; replacement `X→X` is harmless.
  - clock: no power_on → `trueTime(5, t) === t`. Sequence `power_on(10, clock=2000-01-01T00:00Z)`, `arrival(11, 2000-01-01T00:30Z)`, `clock_check(12, clock 2000-01-01T01:00Z, true 2026-06-01T07:30Z)` given in reversed order → `trueTime(11, …)` = `2026-06-01T07:00Z`. Same without the check → `null`. Two outages: segment 2 uses only its own check. Segment-0 check with deviation does not change `trueTime` for segment-0 seqs.
- [ ] **Step 2:** `npm test -- domain` → FAIL.
- [ ] **Step 3:** Implement. Rounding approach: `Number(Math.round(Number(x.toPrecision(15) + 'e2')) + 'e-2')` (kills binary noise, then half-up).
- [ ] **Step 4:** `npm test -- domain` → PASS.
- [ ] **Step 5: Commit** `feat: domain primitives for rounding, ring identity and clock correction`.

---

### Task 5: Loft resolution and race report

**Files:**
- Create: `src/domain/lofts.ts`, `src/domain/race-report.ts`
- Test: `src/domain/lofts.spec.ts`, `src/domain/race-report.spec.ts`

**Interfaces:**
- Consumes: Task 4 types and functions.
- Produces (`lofts.ts`):
  - `inferTimerLofts(races: RaceDef[], arrivals: Extract<TimerEvent,{type:'arrival'}>[], rings: RingIndex): Map<string, string | null>` — for each timer, count `loftId` of entries matched by (arrival.raceId, birdOf(ring)); unique max → loft, otherwise `null`.
  - `timerLoftFor(timerId: string, race: RaceDef, inferred: Map<string, string|null>): { loftId: string | null; tier: 'explicit' | 'inferred' | 'unknown' }` — explicit iff `timerId` is a key of `race.distancesM`.
- Produces (`race-report.ts`):
  ```ts
  type EntryStatus = 'finished' | 'pending_clock_check' | 'not_arrived' | 'ambiguous' | 'invalid_entry';
  interface EntryReport {
    ring: string; loftId: string; status: EntryStatus;
    distanceM: number | null;
    finish: null | { timerId: string; seq: number; ringRead: string; rawClock: number; trueTime: number; offsetMs: number; loftTier: 'explicit'|'inferred'|'unknown' };
    speedMPerMin: number | null;   // rounded
  }
  interface RaceReport { raceId: string; releaseAt: number; entries: EntryReport[]; timers: { timerId: string; loftId: string | null; tier: string }[] }
  interface RaceInput { race: RaceDef; allRaces: RaceDef[]; timerEvents: TimerEvent[]; ringReplacements: RingReplacement[] }
  function computeRaceReport(input: RaceInput): RaceReport;
  function toResults(report: RaceReport): { ring: string; speed_m_per_min: number }[];
  ```
  Algorithm = spec §6.4 exactly. Per eligible timer (resolved loft = entry loft, or unknown), walk the bird's arrivals for this race in seq order using the bounded-unknown rule of spec §6.4 (steps 2–3). Bird: any eligible timer with a blocking unknown → `pending_clock_check`; else earliest finish; else `not_arrived`. `invalid_entry` when distance missing, non-finite or `<= 0`. `ambiguous` when two entries of this race share a bird (`birdOf`) — both excluded. `toResults` keeps `finished`, sorts speed desc then ring asc.

- [ ] **Step 1: Write failing tests** (`race-report.spec.ts`), using release `2026-06-01T06:00:00Z`:
  - Basic: loft A 60000 m arrival 07:00:00Z → 1000; loft B 45500 m 06:50:00Z → 910; loft C 100000 m 07:21:00Z → 1234.57. `toResults` → `[C 1234.57, A 1000, B 910]`.
  - Pre-release entry at 05:50 then post-release 07:00 → 1000. Repeated entries 07:00 and 07:05 → 1000. Arrival exactly at release instant only → `not_arrived`.
  - Non-entered ring arrival is ignored; an arrival tagged `race_id` R2 for a ring also entered in R1 does not finish R1 (Review Focus 4).
  - Foreign visit, explicit tier: timer `B` (= loft key) records A's bird at 06:40, timer `A` at 07:00 → A finishes at 07:00 (1000).
  - Foreign visit, inferred tier: timers `T-a`/`T-b` record their own lofts' birds in this and another race; `T-b` records A's bird first → ignored.
  - Unknown-tier timer (tied inference counts that the tie-break cannot resolve) falls back to ring-only matching.
  - Outage without check before the finish → `pending_clock_check`, absent from results; later-seq unknown arrival after a known finish does not block.
  - Ring replaced: entry `UA-1`, timer reads `UA-9`, replacement `UA-1→UA-9` → finished, result ring `UA-1`. Without replacement → `not_arrived`.
  - Two entries sharing a bird → both `ambiguous`.
  - Distance `0`, `-5`, missing → `invalid_entry`; others still ranked (Review Focus 5).
  - Ties: equal speeds sorted by ring asc.
- [ ] **Step 2:** `npm test -- race-report lofts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: race report with loft resolution and arrival selection`.

---

### Task 6: Shared scenario fixtures and order-independence property

**Files:**
- Create: `test/scenarios/*.json`, `test/scenarios/load.ts`, `test/scenarios/scenarios.spec.ts`

**Interfaces:**
- Produces: fixture format
  ```json
  { "name": "...", "fact": "brief fact being exercised", "events": [ /* raw protocol events */ ],
    "expected": { "<race_id>": [ {"ring": "...", "speed_m_per_min": 0} ] } }
  ```
  and `loadScenarios(): Scenario[]`, `toRaceInput(events: RawEvent[], raceId: string): RaceInput` (parses with `parseEvent`, dedups by idempotency key keeping the first — mirrors the store; maps `NormalizedEvent` to domain types).
- Scenarios (one file each, hand-computed expectations with the arithmetic in a `"notes"` field): `01-basic`, `02-duplicates`, `03-race-event-last`, `04-pre-release-and-repeats`, `05-non-entered-birds`, `06-outage-with-check`, `07-outage-check-missing`, `08-multiple-outages`, `09-ring-replaced-chain-late`, `10-ring-replaced-never`, `11-foreign-loft-explicit`, `12-foreign-loft-inferred`, `13-bad-distance`, `14-timestamp-formats`, `15-two-races-same-birds`.

- [ ] **Step 1: Write the test** `scenarios.spec.ts`: for every scenario and race, `toResults(computeRaceReport(toRaceInput(events)))` equals `expected`; then the same for 25 seeded permutations of the events with ~30 % random duplicates each (seeded PRNG, e.g. mulberry32) — results must be identical.
- [ ] **Step 2:** Run → any failures are real bugs in Tasks 4–5 or in fixture arithmetic; fix the side that contradicts the spec (never loosen the test to pass).
- [ ] **Step 3:** PASS.
- [ ] **Step 4: Commit** `test: scenario fixtures and order-independence property test`.

---

### Task 7: Results and report API

**Files:**
- Create: `src/races/races.module.ts`, `src/races/race-context.repository.ts`, `src/races/races.controller.ts`
- Test: `test/integration/results.int-spec.ts`

**Interfaces:**
- Consumes: `computeRaceReport`, `toResults` (Task 5); `EventEntity` repository (Task 3); `loadScenarios` (Task 6).
- Produces: `RaceContextRepository.load(raceId: string): Promise<RaceInput | null>` — `null` if no race event. Loads: the race; all races; all timer events of every timer (loft-inference tie-break depends on other timers, §6.2); all ring replacements. Payload rows are `NormalizedEvent` JSON mapped to domain types.
- Produces endpoints: `GET /races/:raceId/results` → `200` results array or `404 {"message":"race not found"}`; `GET /races/:raceId/report` → `RaceReport` with instants rendered as ISO strings; `GET /races` → `[{raceId, releaseAt}]` (for the UI and reviewers).

- [ ] **Step 1: Write failing tests:** for every scenario fixture, POST all events (shuffled, duplicated) through HTTP, then `GET /races/{id}/results` deep-equals `expected`; unknown race → 404; race id with spaces/slash URL-encoded round-trips; report for `07-outage-check-missing` shows `pending_clock_check`.
- [ ] **Step 2:** `docker compose run --rm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: race results and report endpoints`.

---

### Task 8: Clock integrity (the dispute)

**Files:**
- Create: `src/domain/integrity.ts`, `src/timers/timers.module.ts`, `src/timers/timers.controller.ts`
- Modify: `src/domain/race-report.ts` (add `timerSuspicious: boolean` to `EntryReport.finish`)
- Test: `src/domain/integrity.spec.ts`, `test/integration/integrity.int-spec.ts`

**Interfaces:**
- Produces: `checkTimerIntegrity(timerId: string, events: TimerEvent[], toleranceMs: number): { timerId: string; verdict: 'ok' | 'suspicious'; findings: { code: 'check_deviation_before_outage' | 'inconsistent_checks' | 'clock_went_backwards'; seq: number; detail: string }[] }`.
- Produces endpoints: `GET /timers/:timerId/integrity` (404 if no events for the timer), `GET /timers` → `[{timerId, verdict}]`.

- [ ] **Step 1: Write failing tests:** segment-0 check off by 5 min → `check_deviation_before_outage`; off by 1 s with tolerance 2000 → `ok`; two checks in one segment implying offsets differing by 10 min → `inconsistent_checks`; arrival seq 5 clock 07:00 and seq 6 clock 06:00 in one segment → `clock_went_backwards`; a power_on reset between them → no finding; honest timer → `ok` with no findings. Integration: endpoint returns the same for posted events.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS (`docker compose run --rm test`).
- [ ] **Step 5: Commit** `feat: timer clock integrity report`.

---

### Task 9: Timer simulator with ground-truth oracle

**Files:**
- Create: `src/simulator/main.ts`, `model.ts`, `chaos.ts`, `sender.ts`, `oracle.ts`
- Modify: `docker-compose.yml` (add `simulator` service and `simout` volume)
- Test: `src/simulator/model.spec.ts`, `src/simulator/chaos.spec.ts`

**Interfaces:**
- Consumes: only `src/protocol` (`RawEvent` wire shape). **Must not import `src/domain`** — the oracle is independent (ADR-0008).
- Produces: `generateRace(rng: Rng, runId: string, raceNo: number, startAt: number): { events: RawEvent[]; expected: {ring:string; speed_m_per_min:number}[] }` — 6 lofts (`loft-01..06`, timer ids equal loft ids, 40–250 km), 3–5 birds each, true speeds 800–1500 m/min, ~10 % lost birds. Per race include: pre-release entries, repeated entries, non-entered home birds, one foreign visit before reaching home, one outage (`power_on` with clock reset to `2000-01-01T00:00:00Z` + elapsed, later `clock_check`), one ring replacement reported late and one never reported (that bird is excluded from `expected`), and after the race one timer whose clock is moved +7 min followed by a `clock_check` (tamper; results unaffected). Expected speeds computed from the model's true times with its own rounding.
- Produces: `deliver(events, rng): RawEvent[][]` (chaos.ts) — batches with shuffling, ~15 % duplicates, `race` event delayed past some arrivals in one of three races, one timer silent then bursting.
- Produces: `sender.ts` `send(event)`: POST with 5 s timeout, retry with exponential backoff on non-2xx or network error, forever, logging.
- Env: `APP_URL` (default `http://app:8080`), `SIM_SEED` (default 42), `SIM_RACE_INTERVAL_S` (default 60), `SIM_OUT_DIR` (default `/simout`). Run id = start time in ms (base36); timer `seq` base = start time in ms so seq keeps growing across restarts. Writes `${SIM_OUT_DIR}/${raceId}.json` = `{ raceId, expected, complete: boolean }`, `complete` set after the last event is acknowledged.
- Compose: `simulator` uses runtime image, `command: ["node","dist/simulator/main.js"]`, `depends_on: app: condition: service_healthy`, volume `simout:/simout`, `restart: unless-stopped`.

- [ ] **Step 1: Write failing tests:** `generateRace` with the same seed is deterministic; every entered non-lost bird whose ring replacement was reported appears in `expected`; never-reported bird absent; all `arrival` seqs strictly increase per timer; `deliver` output contains every input event at least once.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Verify:** `docker compose up -d --build`; after ~90 s `curl localhost:8080/races` lists races and results are non-empty.
- [ ] **Step 6: Commit** `feat: timer simulator with ground-truth expectations`.

---

### Task 10: Verification scripts

**Files:**
- Create: `src/tools/verify-oracle.ts`, `src/tools/conformance.ts`, `scripts/verify.sh`, `scripts/clean-clone-check.sh`
- Modify: `docker-compose.yml` (`verify` service, profile `test`, test image, mounts `simout` read-only, `APP_URL=http://app:8080`)

**Interfaces:**
- `verify-oracle.ts`: for each `complete` file in `/simout`, `GET /races/{id}/results` must deep-equal `expected`; prints a table; exit 1 on any mismatch or if no complete race exists.
- `conformance.ts`: runs every `test/scenarios` fixture against the running app over HTTP with ids prefixed by a fresh run id (rings in `expected` prefixed too), events shuffled + duplicated; exit 1 on mismatch.
- `scripts/verify.sh`: `docker compose up -d --build`, wait for health, wait until ≥1 complete simulated race (timeout 5 min), `docker compose run --rm verify` (conformance + oracle), then integrity of the tampered timer is `suspicious`.
- `scripts/clean-clone-check.sh`: clone `HEAD` into a temp dir with a unique compose project name, `verify.sh` there, `docker compose down`, `up -d` again, check a previously seen race still returns results, then `down -v` and remove the temp dir.

- [ ] **Step 1:** Implement scripts. **Step 2: Verify:** `scripts/verify.sh` → exit 0; `scripts/clean-clone-check.sh` → exit 0.
- [ ] **Step 3: Commit** `test: black-box conformance, oracle and clean-clone verification`.

---

### Task 11: API docs and minimal read-only page

**Files:**
- Create: `src/openapi.ts`, `src/ui/ui.controller.ts`, `src/ui/index.html`
- Modify: `src/main.ts`, `Dockerfile` (copy `index.html`)

**Interfaces:**
- Swagger UI at `/docs` from a hand-written OpenAPI document (`src/openapi.ts`) covering all endpoints and the five event shapes with examples; `SwaggerModule.setup('docs', app, document)`.
- `GET /` serves `index.html`: plain HTML + vanilla JS, no build; lists `/races`, shows results and report per race, `/timers` with verdicts; auto-refresh every 5 s.

- [ ] **Step 1:** Integration test: `GET /docs` → 200 HTML; `GET /` → 200 containing `<title>Pigeon Race</title>`.
- [ ] **Step 2:** FAIL → implement → PASS.
- [ ] **Step 3: Commit** `feat: Swagger docs and read-only results page`.

---

### Task 12: Documentation pass

**Files:**
- Modify: `README.md` (English), `docs/ai-workflow.md`
- Create: `docs/assumptions.md`

- [ ] **Step 1:** README: what it does (5 lines), quick start (`docker compose up`, URLs), run tests (`docker compose run --rm test`, `scripts/verify.sh`), API with curl examples, architecture diagram, decisions → ADR links, assumptions link, AI workflow link, what is missing / next steps, time spent.
- [ ] **Step 2:** `docs/assumptions.md`: every assumption from spec + ADRs as one line each with a link.
- [ ] **Step 3:** `docs/ai-workflow.md`: final account (agents, per-task loop, what reviewers caught, human decisions).
- [ ] **Step 4:** `scripts/clean-clone-check.sh` → exit 0.
- [ ] **Step 5: Commit** `docs: README, assumptions and AI workflow`.
