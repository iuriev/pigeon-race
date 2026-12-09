#!/usr/bin/env bash
# Fresh-clone check: clones the committed HEAD into a temp dir and, under a unique compose project
# name and a free host port (so it can run next to the main stack):
#   1. runs scripts/verify.sh there;
#   2. remembers one complete simulated race with finishers;
#   3. `docker compose down` + `up -d` and checks that race's results are still served, unchanged;
#   4. always cleans up (`down -v`, built images, temp dir) on exit.
# Host prerequisites: docker (with compose v2), curl, node, git.
set -euo pipefail

for tool in docker curl node git; do
  command -v "$tool" >/dev/null 2>&1 || { echo "FAIL: required tool '$tool' is not installed or not on PATH" >&2; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "FAIL: 'docker compose' (v2) is not available" >&2; exit 1; }

REPO="$(cd "$(dirname "$0")/.." && pwd)"
HEALTH_TIMEOUT_S="${HEALTH_TIMEOUT_S:-180}"

step() { printf '\n==> [clean-clone] %s\n' "$*"; }

TMP="$(mktemp -d "${TMPDIR:-/tmp}/pigeon-clean-clone.XXXXXX")"
CLONE="${TMP}/repo"
export COMPOSE_PROJECT_NAME="pigeon-clean-$(date +%s)-$$"
APP_PORT="$(node -e 'const s = require("net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });')"
export APP_PORT
BASE="http://localhost:${APP_PORT}"

cleanup() {
  local code=$?
  trap - EXIT
  step "Cleaning up (project ${COMPOSE_PROJECT_NAME}, exit code ${code})"
  if [[ -f "${CLONE}/docker-compose.yml" ]]; then
    (cd "${CLONE}" && docker compose --profile test down -v --remove-orphans --rmi local) || true
  fi
  rm -rf "${TMP}"
  exit "$code"
}
trap cleanup EXIT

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

step "Cloning HEAD ($(git -C "${REPO}" rev-parse --short HEAD)) of ${REPO} into ${CLONE}"
git clone --quiet --no-hardlinks "${REPO}" "${CLONE}"
cd "${CLONE}"
echo "project=${COMPOSE_PROJECT_NAME} APP_PORT=${APP_PORT}"

step "Running scripts/verify.sh in the clean clone"
scripts/verify.sh

step "Remembering a complete simulated race with finishers"
docker compose exec -T simulator node -e '
  const fs = require("fs");
  const done = fs.readdirSync("/simout").filter((f) => f.endsWith(".json") && !f.startsWith(".")).sort()
    .map((f) => JSON.parse(fs.readFileSync("/simout/" + f, "utf8")))
    .filter((s) => s.complete === true && s.expected.length > 0);
  if (done.length === 0) process.exit(1);
  console.log(JSON.stringify(done[0]));
' >"${TMP}/before.json" || fail "no complete simulated race with finishers"
RACE_ID="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).raceId)' "${TMP}/before.json")"
echo "race ${RACE_ID}: $(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).expected.length)' "${TMP}/before.json") expected finishers"

step "docker compose down (volumes kept) and up -d again"
docker compose down
docker compose up -d

step "Waiting for ${BASE}/health (timeout ${HEALTH_TIMEOUT_S}s)"
deadline=$((SECONDS + HEALTH_TIMEOUT_S))
until curl -fsS --max-time 10 "${BASE}/health" >/dev/null 2>&1; do
  ((SECONDS < deadline)) || fail "app not healthy after restart within ${HEALTH_TIMEOUT_S}s"
  sleep 2
done

step "Results of ${RACE_ID} survived down/up"
ENC="$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "${RACE_ID}")"
curl -fsS --max-time 10 "${BASE}/races/${ENC}/results" >"${TMP}/after.json" || fail "GET results of ${RACE_ID} failed after restart"
node -e '
  const fs = require("fs");
  const { deepStrictEqual } = require("assert/strict");
  const want = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).expected;
  const got = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  if (!Array.isArray(got) || got.length === 0) { console.error("empty results after restart"); process.exit(1); }
  try { deepStrictEqual(got, want); } catch {
    console.error("want " + JSON.stringify(want) + "\ngot  " + JSON.stringify(got)); process.exit(1);
  }
  console.log(got.length + " finishers, identical to the expected results");
' "${TMP}/before.json" "${TMP}/after.json" || fail "results of ${RACE_ID} changed or vanished after down/up"

step "clean-clone-check.sh: ALL CHECKS PASSED"
