# ADR-0001: Stack — NestJS, PostgreSQL, Drizzle, zod, Jest

## Context
The brief lets the candidate choose and asks to "take what you'd use at work and explain why".
Constraints: free images, amd64 + arm64, run with Docker only, reviewer has 30 minutes.

## Decision
- **TypeScript + NestJS** — the author's daily stack; modules/DI keep HTTP, persistence and the
  pure domain separate; familiar to most reviewers.
- **PostgreSQL 16** (official multi-arch image) — unique constraints give idempotent ingest
  without application locks; `jsonb` keeps the raw event for audit.
- **Drizzle ORM + drizzle-kit migrations** — SQL-first, pure JS driver (`pg`), no native query
  engine binaries, so no arm64/alpine surprises.
- **zod** — one schema gives runtime validation and TS types; shared by API and simulator.
- **Jest** — Nest default; unit tests for the domain, integration tests against real Postgres.
- **node:22-alpine** runtime, one image for app, simulator and test runner.

## Alternatives
- Go/Python — fine, but not the author's strongest stack; no benefit for this scope.
- Prisma — heavier, engine binaries per platform; TypeORM — decorator-heavy, weaker typing.
- SQLite — "database as a separate service" is a hard requirement.
- class-validator — awkward for a discriminated union of 5 event types.

## Consequences
Tests and app run in containers; the reviewer needs no local Node.
