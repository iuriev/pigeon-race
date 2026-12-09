# ADR-0006: Idempotency and status codes

## Context
"2xx means accepted. After an error or timeout the sender retries." So any non-2xx may cause
endless retries, and a rejected `race` would make the whole race return 404.

## Decision
- Keys: `race` → `race_id`; timer events → (`timer_id`, `seq`) shared across types;
  `ring_replaced` → (`old_ring`, `new_ring`). Enforced by one unique `idem_key` column.
- An `arrival` with `race_id` null, `""` or missing (a bird not entered in any race) is accepted, not
  `400`: it is a real timer record, never a finish, but still a known-time point on its timer.
- Duplicates compared after normalization (UTC instants, key order) → `200 duplicate`.
- Same key, different payload → keep first, `200 conflict_ignored`; the conflict is logged and kept in
  `event_conflicts` as an audit trail (not exposed via the API).
- `400` only for payloads that can never become valid (bad JSON, unknown type, missing/mistyped
  required field, unparseable timestamp).
- Semantic problems (entry without distance, duplicated ring in entries) are accepted and handled
  per entry at compute time.

## Alternatives
- `409` on conflicts / `400` on semantic issues — "correct REST", but with a retrying sender it means
  retry storms and lost races.
- Last-write-wins for `race` — makes results depend on delivery order.

## Consequences
No event that could matter is ever lost. Semantic problems are visible per entry in `/races/{id}/report`;
conflicting resends are in the logs and in `event_conflicts` (audit trail, not exposed via the API).
