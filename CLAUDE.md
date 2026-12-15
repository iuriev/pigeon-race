# CLAUDE.md — instructions for AI agents working in this repository

## What this is
Pigeon race results service (test task, Tech Lead / AI-driven development).
Requirements source of truth: `docs/brief.md` (verbatim brief). Interpretation: `docs/specs/001-race-results/spec.md`,
decisions: `docs/adr/`, mapping brief → code → proof: `docs/specs/001-race-results/traceability.md`,
work breakdown: `docs/specs/001-race-results/plan.md`.

## Spec-driven workflow (mandatory)
1. Brief → spec → ADR → plan → task → tests → code. Never implement behaviour that is not in the spec.
2. If code needs a decision the spec does not make: stop, propose a spec/ADR change, get it approved, then code.
3. Each plan task is implemented by a fresh implementer subagent, then gated by `spec-reviewer` and
   `code-reviewer` (see `.claude/agents/`). A task is done only when both approve and its tests pass in Docker.
4. Update `traceability.md` when a task adds a proof (test, script) for a brief requirement.

## Architecture rules
- `src/domain/**` is pure: no imports from `@nestjs/*`, `typeorm`, `pg`, `src/db`, `src/protocol`. Instants are epoch-ms numbers (UTC).
- Results are computed on read from stored raw events (ADR-0002). No derived tables.
- `POST /events` never returns 4xx for something that could be valid later (ADR-0006).
- `GET /races/{id}/results` returns exactly `[{ring, speed_m_per_min}]` — no extra fields.
- The simulator (`src/simulator/**`) must not import `src/domain/**`: it is an independent oracle (ADR-0008).

## Commands
- Everything (app + db + simulator): `docker compose up --build`
- All tests (lint, typecheck, unit, integration): `docker compose run --rm --build test`
- Unit tests locally: `npm test`; single file: `npm test -- <pattern>`
- End-to-end verification: `scripts/verify.sh`; fresh-clone check: `scripts/clean-clone-check.sh`
- CI (added after review feedback): `.github/workflows/ci.yml` runs the Docker test suite and `scripts/clean-clone-check.sh` on every push

## Testing rules
- Tests come with the code in the same task. Assertions use exact values from the spec/brief.
- Never weaken or delete a failing test to make it pass; find which side contradicts the spec.
- Domain behaviour is also covered by `test/scenarios/*.json` fixtures, which must hold under permutation + duplication.

## Commits
- Conventional prefixes (`feat:`, `fix:`, `test:`, `docs:`, `chore:`), one commit per plan task minimum, never squash.
- English only in code, docs and commit messages.
- End every commit message with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01QCQTZPx1hanGbyaD9CyPAu
  ```
