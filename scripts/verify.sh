#!/usr/bin/env bash
# End-to-end black-box verification of the running stack:
#   1. build and start app + db + simulator, wait for the app healthcheck (`up --wait`);
#   2. wait until the simulator has at least one complete race (ground truth in the simout volume);
#   3. `verify` container: every scenario fixture over HTTP (shuffled, re-sent, prefixed ids)
#      + every complete simulated race vs its expected results;
#   4. clock integrity: the tampered timer (sim-loft-04..06) is `suspicious` with
#      `check_deviation_before_outage`; the honest outage timers (sim-loft-01..03) are not suspicious.
# Safe to run repeatedly against a persistent database. Host port: APP_PORT (default 8080).
# Host prerequisites: docker (with compose v2) and bash. Every HTTP call and JSON parse runs in a
# container (`simulator` / `verify`), so the host needs no curl, node or git.
set -euo pipefail

command -v docker >/dev/null 2>&1 || { echo "FAIL: required tool 'docker' is not installed or not on PATH" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "FAIL: 'docker compose' (v2) is not available" >&2; exit 1; }

cd "$(dirname "$0")/.."
export APP_PORT="${APP_PORT:-8080}"
HEALTH_TIMEOUT_S="${HEALTH_TIMEOUT_S:-180}"
RACE_TIMEOUT_S="${RACE_TIMEOUT_S:-300}"
export HONEST_TIMEOUT_S="${HONEST_TIMEOUT_S:-180}"
export TAMPER_TIMEOUT_S="${TAMPER_TIMEOUT_S:-60}"

step() { printf '\n==> %s\n' "$*"; }
diagnose() {
  echo "---- last 50 log lines: app ----" >&2
  docker compose logs --no-color --tail 50 app >&2 || true
  echo "---- last 50 log lines: simulator ----" >&2
  docker compose logs --no-color --tail 50 simulator >&2 || true
}
fail() {
  echo "FAIL: $*" >&2
  diagnose
  exit 1
}

# Summary of the simulator's output volume: "<complete> <incomplete> <comma-separated incomplete ids>".
simout_summary() {
  docker compose exec -T simulator node -e '
    const fs = require("fs");
    const all = fs.readdirSync("/simout").filter((f) => f.endsWith(".json") && !f.startsWith("."))
      .map((f) => { try { return JSON.parse(fs.readFileSync("/simout/" + f, "utf8")); } catch { return null; } })
      .filter(Boolean);
    const done = all.filter((s) => s.complete === true);
    const open = all.filter((s) => s.complete !== true).map((s) => s.raceId);
    console.log(done.length + " " + open.length + " " + (open.join(",") || "-"));
  ' 2>/dev/null || echo "0 0 -"
}

step "Building and starting app, db and simulator (APP_PORT=${APP_PORT}); waiting for app health (timeout ${HEALTH_TIMEOUT_S}s)"
# --wait: returns once every service is running and the app's (and db's) healthcheck is healthy.
docker compose up -d --build --wait --wait-timeout "${HEALTH_TIMEOUT_S}" || fail "stack not up and healthy after ${HEALTH_TIMEOUT_S}s"
echo "app is healthy"

step "Waiting for at least one complete simulated race (timeout ${RACE_TIMEOUT_S}s)"
deadline=$((SECONDS + RACE_TIMEOUT_S))
while :; do
  read -r complete incomplete open_ids <<<"$(simout_summary)"
  ((complete >= 1)) && break
  ((SECONDS < deadline)) || fail "no complete simulated race after ${RACE_TIMEOUT_S}s"
  echo "  complete=${complete} in-progress=${incomplete} ... waiting"
  sleep 5
done
echo "complete=${complete} in-progress=${incomplete} (${open_ids})"

step "Running conformance (scenario fixtures) and oracle (simulated races) in the verify container"
docker compose run --rm --build verify || fail "verify container reported failures"

step "Clock integrity in the verify container: tampered timer suspicious, honest timers ok (tamper timeout ${TAMPER_TIMEOUT_S}s, honest timeout ${HONEST_TIMEOUT_S}s)"
docker compose run --rm -e HONEST_TIMEOUT_S -e TAMPER_TIMEOUT_S verify npx tsx src/tools/verify-integrity.ts ||
  fail "clock integrity check failed"

step "verify.sh: ALL CHECKS PASSED"
