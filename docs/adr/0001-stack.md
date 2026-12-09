# ADR-0001: Stack — NestJS, class-validator, TypeORM, PostgreSQL, Vitest

## Context
The brief lets the candidate choose and asks to "take what you'd use at work and explain why".
Constraints: free images, amd64 + arm64, run with Docker only, reviewer has 30 minutes.

## Decision
- **TypeScript + NestJS 12** (ESM) — the team's daily stack; modules/DI keep HTTP, persistence and the
  pure domain separate; familiar to most reviewers.
- **class-validator + class-transformer** — the standard Nest validation approach, the one we use at work.
  `POST /events` carries a union of five event types, so a small custom pipe reads `type`, picks the DTO
  class and validates it (the global `ValidationPipe` cannot pick a class from a union by itself).
- **TypeORM 1.x** via `@nestjs/typeorm` — the ORM we use at work; pure JS with the `pg` driver (no native
  binaries → no arm64 surprises). Entities and migrations are registered as explicit class lists (no globs,
  which are fragile under ESM). Migrations are committed and run on startup (`migrationsRun: true`).
  `synchronize` is off.
- **PostgreSQL 16** (official multi-arch image) — unique constraints give idempotent ingest
  (`INSERT … ON CONFLICT DO NOTHING` via `orIgnore()`); `jsonb` keeps the raw event for audit.
- **Vitest** — Nest 12 packages are ESM-only and Nest's generated ESM projects default to Vitest;
  Jest would need `require(esm)` workarounds. Unit tests for the domain, integration tests against real Postgres.
- **node:24-alpine** (Node 24 LTS) runtime, one image for app, simulator and test runner.

## Alternatives
- zod + Drizzle — considered first (one schema for types and validation, SQL-first). Rejected in favour of the
  stack the team uses daily: familiarity and reviewability matter more than marginal ergonomics here.
- Prisma — engine binaries per platform. SQLite — "database as a separate service" is a hard requirement.
- Go/Python — no benefit for this scope.

## Consequences
- Domain stays independent of TypeORM entities: repositories map rows to plain domain types.
- Tests and app run in containers; the reviewer needs no local Node.
