# How AI agents were used

How the work was done, from brief to release. Tooling: Claude Code (Opus 5.5) as orchestrator, with the
Superpowers skills (brainstorming → writing-plans → subagent-driven-development) and project agents in
`.claude/agents/`.

## Roles

| Who | Responsibility |
|---|---|
| Human (tech lead) | Product and stack decisions, approval of spec / ADRs / plan, final review |
| Orchestrator agent | Brief analysis, questions, spec, ADRs, plan, dispatching and integrating subagents |
| Implementer subagents | One fresh subagent per plan task (tests + code), no memory of other tasks |
| `spec-reviewer` | Gate: diff matches spec, ADRs and plan task exactly |
| `code-reviewer` | Gate: correctness bugs, test quality, typing, simplicity |
| `test-engineer` | Adversarial scenarios derived from the brief's facts |
| `protocol-conformance` | Black-box HTTP probing of the running stack, like the organizers' grader |
| `release-verifier` | Fresh clone, follow README only, 30-minute reviewer simulation |

## Phase log

### 1. Brief analysis and questions
- The orchestrator read the brief, listed protocol gaps (timer ↔ loft link missing, clock correction
  semantics, late/missing ring replacements, retries vs status codes) and asked the human 14 questions with
  proposed defaults.
- Human decisions: NestJS; spec-driven workflow with specs in the repo; English docs; no time cap — finish,
  then measure; implementation via separate subagents; "choose the highest-quality option and record it as
  an ADR" for the timer ↔ loft question; pending birds when a clock check is missing.

### 2. Approaches
- Three architectures offered (compute-on-read / projection-on-write / cached hybrid); human chose
  compute-on-read (ADR-0002).

### 3. Spec and independent review
- Spec drafted, then checked by a fresh "builder" subagent that had to plan from it without asking anyone,
  and by an advisor model. Findings that changed the design:
  - First fetch of the brief was a paraphrase → the brief was re-downloaded verbatim (`docs/brief.md`);
    it revealed that grading compares *their own scenario* to known answers.
  - `409`/`400` on conflicts or semantic issues would cause endless retries and could drop whole races →
    ADR-0006 (4xx only for never-valid payloads).
  - Ring-only matching would accept a finish in a neighbour's loft → tiered loft resolution (ADR-0003).
  - Simulator restarts with persisted data would collide on ids → run-scoped ids (ADR-0008).
- Library docs checked before planning: NestJS 12 is ESM-only → Vitest and Node 24 (ADR-0001).
- Human changed the stack to class-validator + TypeORM (team's daily stack) → ADR-0001 rewritten.

### 4. Plan
- `docs/specs/001-race-results/plan.md`: 12 tasks, each with interfaces, exact test values and a commit.
- `docs/specs/001-race-results/traceability.md`: every brief requirement → spec → task → proof.

### 5. Implementation

#### Per-task loop

The orchestrator kept an execution ledger: dispatches, review verdicts, rulings and parked items.
Before the first task it ran a pre-flight scan of the plan for interface conflicts between tasks. That scan
found one: the conformance tool imports the test fixture loader, which sits outside the production build. It
was ruled on before any code was written: `src/tools` runs with `tsx` in the test image. Then, for each of
the 12 plan tasks:

1. **Implement.** A fresh implementer subagent with no memory of earlier tasks got the plan task, the spec
   sections and the current `BASE` commit. It wrote tests and code, ran them in Docker and committed.
2. **Review in parallel.** `spec-reviewer` (does the diff do exactly what the spec, ADRs and plan say?) and
   `code-reviewer` (bugs, test strength, typing, simplicity) each reviewed `BASE..HEAD` independently.
3. **Fix rounds.** Findings went back to the *same* implementer, resumed with its context, rather than
   to a new agent. A round was capped at 5 iterations; no task needed more than 2.
4. **Scoped re-review.** The reviewers re-checked only the fix range and the findings they had raised. A task
   was done when both approved and the tests were green in Docker.

Two tasks were added during execution. **7b** made the protocol leniency changes found by the conformance
run. **10b** made verification need only Docker on the host. Both went through the full loop; the 10b review came back clean.

#### Extra agents

- **`test-engineer`**, after the domain tasks, derived hostile scenarios from the brief's facts and wrote
  fixtures **16–28** with hand-computed expected values. Examples: a check before its `power_on`, two outages
  with checks delivered in reverse, an arrival exactly at release in ms, rounded ties, a ring merge that
  makes entries ambiguous, simultaneous races, and a timer named after another race's loft. 12 of the 13
  passed on the first run. Fixture 20 (rounded-tie order) failed and changed the sort rule (below).
- **`protocol-conformance`**, after Task 7, probed the running stack over HTTP like an external grader and
  did not read `src/`. It passed overall but found three deviations: a non-JSON `Content-Type` → `400`, scalar
  coercion that contradicted the spec's "strict types", and lowercase `t`/`z` → `400`. All three became
  Task 7b.

#### What the reviewers caught (examples)

| Task | Finding | Outcome |
|---|---|---|
| 1 | Container healthcheck on `localhost` resolved to `::1`, which the app did not listen on, so the app was never healthy | healthcheck on `127.0.0.1` |
| 2 | Impossible dates (`2026-02-30`) rolled over silently; `seq` above 2^53 was accepted | `400`; spec §5.1 amended |
| 3 | A NUL byte or lone surrogate in a string → permanent `500` (Postgres rejects it), which a retrying sender would hit forever; the 100 kB default body limit → `413` for a big `race`; deep nesting → `500` | `400` for unstorable input, 10 MB limit, iterative walk with a depth cap |
| 4 | `roundHalfUp2` returned `NaN` for numbers in exponent notation | exponent-safe rounding |
| 5 | Loft inference counted arrivals, so a visitor entering twice could outvote a resident; a non-finite speed → `NaN`/`500`; the pending rule was too strict, so a bird could stay pending forever | distinct (race, bird) counting with a tie-break; `invalid_entry`; unknown times bounded by neighbouring known times; spec amended twice |
| 6 | Float noise in the exact speed beat the ring tiebreak: with decimal distances, two equal speeds differed in the 16th digit | exact tie = equal at 15 significant digits; spec §5.2 amended |
| 6 | A fixture meant to prove "missing check → pending" also passed without the rule | fixture rewritten so it discriminates |
| 7 | The race load was not snapshot-consistent | `REPEATABLE READ` load |
| 7 (conformance) | A JSON body sent with a non-JSON `Content-Type` → `400`, i.e. infinite retries by a sender that always uses form encoding | parse JSON whatever the `Content-Type` (ADR-0006) |
| 10 | `/timers` output was passed through `argv`, which breaks after ~20 runs on `ARG_MAX` | parsing moved into a container tool |
| 10 | The script tolerated honest timers flagged `suspicious` (a WARNING fallback). The real cause was a simulator defect: on SIGTERM mid-race it lost events, so a `clock_check` was stored without its `power_on` and an honest timer looked like it was tampered with | durable per-race outbox, re-delivered on restart; the assertion was made strict |
| 10 | `verify.sh` needed `node` and `curl` on the host, but the reviewer has only Docker | Task 10b: every HTTP call and JSON check runs in the `verify` container |
| 11 | The page's auto-refresh could overlap a slow previous refresh | non-overlapping refresh |

Also caught by the orchestrator: an implementer reported 255 tests passing in Docker after adding 10 new ones.
`docker compose run --rm test` had reused a **stale image**. With `--build` the count was 265. Every
documented test command now includes `--build`.

#### Human decisions

The human (tech lead) made the product-level choices and approved the spec, ADRs and plan before implementation started:

- the stack: NestJS first, then a change to class-validator + TypeORM, the team's daily tools (ADR-0001);
- the spec-driven workflow with specs, ADRs and traceability in the repo; English for all docs;
- compute-on-read out of three proposed architectures (ADR-0002);
- the ADR-worthy questions: "pick the highest-quality option and record it" for timer → loft (ADR-0003),
  and pending birds when a clock check is missing (ADR-0004);
- implementation by separate subagents, committed directly to `main`, with a short status after each task;
- no time cap: finish the work, then measure the time.

#### Rulings made by the orchestrator

When a reviewer or test exposed a gap the spec did not settle, the orchestrator made a ruling. Each ruling was
logged with its rationale and "the cost if wrong", then written into the spec, plan or an ADR *before* the code
changed. All of them are listed in [`assumptions.md`](assumptions.md) as *implementation rulings*. Examples:
sort by exact speed, the 15-digit tie, the `+hhmm` offset, `Content-Type` / case / scalar leniency, loading all
timer events, `inconsistent_checks` against all earlier checks, and the simulator's outage/tamper pools and
outbox. One ruling went against a reviewer: the spec-reviewer asked for an SWC compiler for Nest DI under
Vitest, but the code-reviewer had shown empirically that constructor injection already worked, so SWC
was not added.

Items not worth a fix round were **parked** with a reason and are listed in the README under "What is missing".

#### Models

| Role | Model |
|---|---|
| Orchestrator | Opus 5.5 |
| Implementers | Opus for the judgment-heavy tasks (5–10, 12: domain, API, integrity, simulator, verification, docs); Sonnet for mechanical ones (1–4 scaffold / DTOs / store / primitives, 7b leniency, 11 docs page) |
| `spec-reviewer` | Sonnet for most tasks (checking against written text) |
| `code-reviewer` | Opus on risky tasks (domain, ingest, simulator, verification) |
| `test-engineer` | Opus |
| `protocol-conformance` | Sonnet |

The model in each agent's frontmatter is the default. The orchestrator overrode it per dispatch.

#### What did not work or cost time

- **Stale Docker images** gave a false test count once (above). Fixed by always using `--build`.
- **The verification scripts took three rounds** (Task 10, its fix round, Task 10b). The scripts first
  assumed host tools, then masked a simulator defect with a warning, then hit the `argv` limit. The first
  version passed locally, but each problem was real.
- **Simulator restart safety** was underestimated in the plan. It took run-scoped ids, persisted `seq`,
  per-race timer pools and finally the outbox before `down`/`up` in the middle of a race was clean.
- **Spec gaps surfaced mostly in Task 5** (the core domain): two spec amendments in one task. The adversarial
  fixtures in Task 6 caught the only rule the spec had not stated at all (order of rounded ties).
- **Docker contention:** Docker-heavy agents (conformance, tests) could not run in parallel with other
  Docker work, so some steps were serialized.

### 6. Final whole-branch review

After the last task, a review of the whole branch, rather than a single task diff, returned **FIX FIRST**.
Every item was fixed in one final wave. The items:

- **Simulator ids could collide with a grader's ids.** This is the clearest example of why a whole-branch
  review matters. The simulator used timers and lofts `loft-01..06`. Loft inference (ADR-0003) counts a
  timer's arrivals across *all* stored races. A grader timer named `loft-01` (a likely name) would therefore
  be outvoted by the simulator's `loft-01` arrivals, and its inferred loft would flip. The grader's birds would
  then match no timer, and their results would be zero. Every per-task review had passed: the simulator,
  inference and grading were each correct on their own, and the risk only shows when they are read together.
  The collision was verified. Fix: simulator ids are now `sim-loft-01..06`. An integration test pins both
  sides: namespaced ids keep the grader race intact, and the same data with shared ids zeroes it.
- An `arrival` with `race_id` null, `""` or missing got `400`. The brief says timers record birds that were not
  entered in any race, and ADR-0006 reserves 4xx for "can never become valid". Such arrivals are now accepted
  as race-less: they are never a finish, but they are still a known-time point on their timer
  (fixture 29).
- `CLOCK_TOLERANCE_MS` is validated at startup. Timestamps also accept a space instead of `T` (RFC 3339).
  `src` and `test` were formatted with prettier in a separate commit.
- Smaller items: spec drift (status, non-goals, module names, `invalid_entry`, the `idem_key` column);
  conflicts are now described as an audit trail (not readable from `/report`); stale README claims;
  `--build` in the agent definitions; two small hardening fixes in the verification tools.

### 7. Release

- `scripts/clean-clone-check.sh` passes at the final commit: a fresh clone runs `verify.sh` (29/29 fixtures,
  every complete simulated race equal to the oracle, integrity checks), then `down`/`up` persistence.
- The `release-verifier` agent cloned the final commit and followed only the README: PASS (`up` 11 s warm,
  tests 14 s, `verify.sh` 10 s, persistence across `down`/`up`). Its README nits (detached `up`, `/races` empty
  for the first minute, fixture races left in the store) were fixed. A last re-review asked for an entered
  bird's race-less arrival in fixture 29 (it must not count as the finish); added.

### 8. After review feedback (2026-12-15)

Made after the submitted version (tag `submitted-for-review`, commit `400848f`), in response to the reviewer's feedback.
No application code or test changed.

- CI: GitHub Actions runs the Docker test suite and `scripts/clean-clone-check.sh` on every push and pull request.
- README: a "Review in 5 minutes" section with the six key decisions, so the ADRs and agent roles become optional reading.
