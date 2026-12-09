#!/usr/bin/env bash
# Fresh-clone check: clones the committed HEAD into a temp dir and, under a unique compose project
# name and an ephemeral host port (APP_PORT=0, so it can run next to the main stack):
#   1. runs scripts/verify.sh there;
#   2. remembers one complete simulated race with finishers;
#   3. `docker compose down` + `up -d` and checks that race's results are still served, unchanged;
#   4. always cleans up (`down -v`, built images, temp dir) on exit.
# Host prerequisites: docker (with compose v2), git and bash. HTTP calls and JSON comparisons run in
# containers (`simulator` / `verify`).
set -euo pipefail

for tool in docker git; do
  command -v "$tool" >/dev/null 2>&1 || { echo "FAIL: required tool '$tool' is not installed or not on PATH" >&2; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "FAIL: 'docker compose' (v2) is not available" >&2; exit 1; }

REPO="$(cd "$(dirname "$0")/.." && pwd)"
HEALTH_TIMEOUT_S="${HEALTH_TIMEOUT_S:-180}"

step() { printf '\n==> [clean-clone] %s\n' "$*"; }

TMP="$(mktemp -d "${TMPDIR:-/tmp}/pigeon-clean-clone.XXXXXX")"
CLONE="${TMP}/repo"
export COMPOSE_PROJECT_NAME="pigeon-clean-$(date +%s)-$$"
# 0 = Docker picks a free host port; nothing on the host talks to it (checks run in containers).
export APP_PORT=0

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
RACE_ID="$(docker compose exec -T simulator node -e '
  const fs = require("fs");
  const done = fs.readdirSync("/simout").filter((f) => f.endsWith(".json") && !f.startsWith(".")).sort()
    .map((f) => JSON.parse(fs.readFileSync("/simout/" + f, "utf8")))
    .filter((s) => s.complete === true && s.expected.length > 0);
  if (done.length === 0) process.exit(1);
  console.log(done[0].raceId + " " + done[0].expected.length);
')" || fail "no complete simulated race with finishers"
echo "race ${RACE_ID% *}: ${RACE_ID#* } expected finishers"
RACE_ID="${RACE_ID% *}"

step "docker compose down (volumes kept) and up -d again; waiting for app health (timeout ${HEALTH_TIMEOUT_S}s)"
docker compose down
docker compose up -d --wait --wait-timeout "${HEALTH_TIMEOUT_S}" || fail "stack not up and healthy after restart within ${HEALTH_TIMEOUT_S}s"

step "Results of ${RACE_ID} survived down/up (compared in the verify container)"
docker compose run --rm -e RACE_ID="${RACE_ID}" verify npx tsx src/tools/verify-persistence.ts ||
  fail "results of ${RACE_ID} changed or vanished after down/up"

step "clean-clone-check.sh: ALL CHECKS PASSED"
