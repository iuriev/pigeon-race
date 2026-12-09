# Architecture Decision Records

Format: Context → Decision → Alternatives → Consequences. Status of all: **Accepted** unless noted.

| # | Decision |
|---|---|
| [0001](0001-stack.md) | NestJS + class-validator + TypeORM, PostgreSQL, Vitest |
| [0002](0002-event-store-compute-on-read.md) | Store raw events, compute results on read |
| [0003](0003-timer-loft-mapping.md) | Timer → loft mapping: explicit / inferred / unknown, never fatal |
| [0004](0004-clock-correction.md) | Clock correction by seq segments; unknown offset → bird pending |
| [0005](0005-ring-identity.md) | Bird identity = connected component of ring replacements |
| [0006](0006-idempotency-and-status-codes.md) | Idempotency keys; 4xx only for never-valid payloads |
| [0007](0007-clock-integrity-dispute.md) | Chosen dispute: is a loft's clock cheating? |
| [0008](0008-simulator-as-oracle.md) | Simulator generates ground truth and acts as an independent oracle |
