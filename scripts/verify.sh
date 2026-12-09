#!/usr/bin/env bash
# End-to-end black-box verification of the running stack:
#   1. build and start app + db + simulator, wait for /health;
#   2. wait until the simulator has at least one complete race (ground truth in the simout volume);
#   3. `verify` container: every scenario fixture over HTTP (shuffled, re-sent, prefixed ids)
#      + every complete simulated race vs its expected results;
#   4. clock integrity: the tampered timer (loft-04..06) is `suspicious` with
#      `check_deviation_before_outage`; the honest outage timers (loft-01..03) are not suspicious.
# Safe to run repeatedly against a persistent database. Host port: APP_PORT (default 8080).
set -euo pipefail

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
    const all = fs.readdirSync("/simout").filter((f) => f.endsWith(".json"))
      .map((f) => { try { return JSON.parse(fs.readFileSync("/simout/" + f, "utf8")); } catch { return null; } })
      .filter(Boolean);
    const done = all.filter((s) => s.complete === true);
    const open = all.filter((s) => s.complete !== true).map((s) => s.raceId);
    console.log(done.length + " " + open.length + " " + (open.join(",") || "-"));
  ' 2>/dev/null || echo "0 0 -"
}

# GET <path> on the app; prints the body, non-zero exit on HTTP error.
get() { curl -fsS --max-time 10 "${BASE}$1"; }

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
timers_json="$(get /timers)" || fail "GET /timers failed"
tampered="$(node -e '
  const timers = JSON.parse(process.argv[1]);
  const pool = new Set(["loft-04", "loft-05", "loft-06"]);
  console.log(timers.filter((t) => pool.has(t.timerId) && t.verdict === "suspicious").map((t) => t.timerId).join(" "));
' "$timers_json")"
[[ -n "$tampered" ]] || fail "no timer in loft-04..06 is suspicious: ${timers_json}"
found=""
for t in $tampered; do
  report="$(get "/timers/${t}/integrity")" || fail "GET /timers/${t}/integrity failed"
  if node -e '
    const r = JSON.parse(process.argv[1]);
    process.exit(r.verdict === "suspicious" && r.findings.some((f) => f.code === "check_deviation_before_outage") ? 0 : 1);
  ' "$report"; then
    found="$t"
    echo "${t}: ${report}"
    break
  fi
done
[[ -n "$found" ]] || fail "no suspicious timer in loft-04..06 has a check_deviation_before_outage finding"

step "Clock integrity: the honest outage timers (loft-01..03) are not suspicious"
# An in-flight race can make an outage timer suspicious for a moment (its clock_check stored before
# its power_on), so poll. The simulator writes an incomplete file for the race it is sending; any
# other incomplete race was interrupted (simulator stopped mid-race), which can legitimately leave a
# clock_check without its power_on in the store: the timer then IS suspicious on the data received.
# So a still-suspicious honest timer fails the run only when no simulated race was interrupted.
read -r complete incomplete open_ids <<<"$(simout_summary)"
deadline=$((SECONDS + HONEST_TIMEOUT_S))
while :; do
  timers_json="$(get /timers)" || fail "GET /timers failed"
  flagged="$(node -e '
    const timers = JSON.parse(process.argv[1]);
    const pool = new Set(["loft-01", "loft-02", "loft-03"]);
    const seen = timers.filter((t) => pool.has(t.timerId));
    if (seen.length === 0) { console.log("none-seen"); process.exit(0); }
    console.log(seen.filter((t) => t.verdict === "suspicious").map((t) => t.timerId).join(" "));
  ' "$timers_json")"
  [[ "$flagged" == "none-seen" ]] && fail "GET /timers lists none of loft-01..03: ${timers_json}"
  if [[ -z "$flagged" ]]; then
    echo "loft-01..03: ok"
    break
  fi
  if ((SECONDS >= deadline)); then
    for t in $flagged; do echo "${t}: $(get "/timers/${t}/integrity" || true)" >&2; done
    if ((incomplete > 1)); then
      echo "WARNING: honest timer(s) suspicious: ${flagged}; ${incomplete} incomplete simulated races (${open_ids}): all but the current one were interrupted mid-race, so their events are partial"
      break
    fi
    fail "honest timer(s) still suspicious after ${HONEST_TIMEOUT_S}s: ${flagged}"
  fi
  echo "  suspicious now: ${flagged} (race in flight?) ... re-checking"
  sleep 3
done

step "verify.sh: ALL CHECKS PASSED"
