#!/usr/bin/env bash
# End-to-end black-box verification of the running stack:
#   1. build and start app + db + simulator, wait for /health;
#   2. wait until the simulator has at least one complete race (ground truth in the simout volume);
#   3. `verify` container: every scenario fixture over HTTP (shuffled, re-sent, prefixed ids)
#      + every complete simulated race vs its expected results;
#   4. clock integrity: the tampered timer (loft-04..06) is `suspicious` with
#      `check_deviation_before_outage`; the honest outage timers (loft-01..03) are not suspicious.
# Safe to run repeatedly against a persistent database. Host port: APP_PORT (default 8080).
# Host prerequisites: docker (with compose v2), curl, node, git.
set -euo pipefail

for tool in docker curl node git; do
  command -v "$tool" >/dev/null 2>&1 || { echo "FAIL: required tool '$tool' is not installed or not on PATH" >&2; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "FAIL: 'docker compose' (v2) is not available" >&2; exit 1; }

cd "$(dirname "$0")/.."
export APP_PORT="${APP_PORT:-8080}"
BASE="http://localhost:${APP_PORT}"
HEALTH_TIMEOUT_S="${HEALTH_TIMEOUT_S:-180}"
RACE_TIMEOUT_S="${RACE_TIMEOUT_S:-300}"
HONEST_TIMEOUT_S="${HONEST_TIMEOUT_S:-180}"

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

# GET <path> on the app; prints the body, non-zero exit on HTTP error.
get() { curl -fsS --max-time 10 "${BASE}$1"; }

# Reads one integrity report on stdin (never argv: reports grow with the data) and prints
# "<verdict> <1 if it has a check_deviation_before_outage finding, else 0>".
integrity_summary() {
  node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const r = JSON.parse(s);
      const dev = r.findings.some((f) => f.code === "check_deviation_before_outage") ? 1 : 0;
      console.log(r.verdict + " " + dev);
    });
  '
}
# Prints the integrity summary of one timer; fails the run if the timer is unknown.
timer_summary() {
  local body
  body="$(get "/timers/$1/integrity")" || fail "GET /timers/$1/integrity failed (timer unknown?)"
  integrity_summary <<<"$body" || fail "unparseable integrity report for $1"
}

step "Building and starting app, db and simulator (APP_PORT=${APP_PORT})"
docker compose up -d --build

step "Waiting for ${BASE}/health (timeout ${HEALTH_TIMEOUT_S}s)"
deadline=$((SECONDS + HEALTH_TIMEOUT_S))
until get /health >/dev/null 2>&1; do
  ((SECONDS < deadline)) || fail "app not healthy after ${HEALTH_TIMEOUT_S}s"
  sleep 2
done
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

step "Clock integrity: the tampered timer (loft-04..06) is suspicious"
found=""
for t in loft-04 loft-05 loft-06; do
  summary="$(timer_summary "$t")" || exit 1 # fail already printed the diagnosis
  read -r verdict deviation <<<"$summary"
  echo "  ${t}: ${verdict}, check_deviation_before_outage=${deviation}"
  if [[ "$verdict" == "suspicious" && "$deviation" == "1" ]]; then found="${found} ${t}"; fi
done
[[ -n "$found" ]] || fail "no timer in loft-04..06 is suspicious with a check_deviation_before_outage finding"
echo "tampered:${found}"

step "Clock integrity: the honest outage timers (loft-01..03) are not suspicious"
# An in-flight race can make an outage timer suspicious for a moment (its clock_check stored before
# its power_on), so poll; interrupted races are re-delivered by the simulator on restart, so a timer
# still suspicious at the timeout is a failure.
deadline=$((SECONDS + HONEST_TIMEOUT_S))
while :; do
  flagged=""
  for t in loft-01 loft-02 loft-03; do
    summary="$(timer_summary "$t")" || exit 1 # fail already printed the diagnosis
    read -r verdict _ <<<"$summary"
    if [[ "$verdict" != "ok" ]]; then flagged="${flagged} ${t}"; fi
  done
  if [[ -z "$flagged" ]]; then
    echo "loft-01..03: ok"
    break
  fi
  if ((SECONDS >= deadline)); then
    for t in $flagged; do echo "${t}: $(get "/timers/${t}/integrity" | head -c 2000 || true)" >&2; done
    fail "honest timer(s) still suspicious after ${HONEST_TIMEOUT_S}s:${flagged}"
  fi
  echo "  suspicious now:${flagged} (race in flight) ... re-checking"
  sleep 3
done

step "verify.sh: ALL CHECKS PASSED"
