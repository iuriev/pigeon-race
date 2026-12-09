# How AI agents were used

Living log, updated as work progresses. Tooling: Claude Code (Opus 5.5) as orchestrator, with the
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
_(filled in per task: reviewer findings, fixes, human interventions)_
