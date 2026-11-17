#!/usr/bin/env bash
# Roadrunner check bodies (.woodpecker/pr-check.yaml, .woodpecker/ci.yaml). Each runs inside
# ci-dagger's pnpm container (Debian bookworm, root) after `pnpm install --frozen-lockfile`.
# Root work (system packages) happens first; the job itself then runs as the image's `node`
# user, like a GitHub-hosted runner: several tests assert permission errors that root never gets.
# Usage: exowatt/rr-ci.sh <job> [shard]
set -euo pipefail

job="${1:?job}"
shard="${2:-}"

# ---- as root ---------------------------------------------------------------------------------
# A newer Debian package than bookworm's, from trixie (the container is thrown away).
from_trixie() {
  echo 'deb http://deb.debian.org/debian trixie main' > /etc/apt/sources.list.d/trixie.list
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq -t trixie "$@" > /dev/null
}

if [ "$(id -u)" = 0 ]; then
  case "${job}" in
    test-web | build) node apps/web/node_modules/playwright/cli.js install-deps chromium ;;
    test-server)
      node apps/server/node_modules/playwright-core/cli.js install-deps chromium
      # GitVcsDriver's sparse-checkout tests need a newer git than bookworm's 2.39.
      from_trixie git
      ;;
    # The relay-state test expects jq 1.7's error on non-JSON input (bookworm has 1.6).
    release-smoke) from_trixie jq ;;
  esac
  chown -R node:node .
  exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node bash "$0" "$@"
fi

# ---- as node ---------------------------------------------------------------------------------
# The workspace's tools (vp, …) on PATH, as setup-vp put them on GitHub-hosted runners.
export PATH="${PWD}/node_modules/.bin:${PATH}"
# Lets a test skip what only fails on this runner (AntigravityInstallation.test.ts).
export T3_ROADRUNNER_CI=1

# Every package the PR check covers (affected-packages.mjs with a root-level change = all,
# minus mobile/marketing/relay/task-cache). Woodpecker hands Dagger no diff, so a PR runs all.
filters() { echo package.json | node exowatt/affected-packages.mjs | sed -n "s/^$1=//p"; }

electron() { vp run --filter @t3tools/desktop ensure:electron; }

case "${job}" in
  typecheck)
    eval "vp run --concurrency-limit 2 $(filters typecheck_filters) typecheck"
    ;;
  test)
    electron
    eval "vp run --parallel --concurrency-limit 2 $(filters test_filters) test"
    ;;
  test-web)
    node apps/web/node_modules/playwright/cli.js install --only-shell chromium
    # The PR engine caps all of a run's steps at 7 GiB with no swap. The shards wait for the whole
    # server/package wave (.woodpecker/pr-check.yaml), but any remaining overlap can still get
    # Chromium OOM-killed (exit 137) or frozen (vitest: "Failed to connect to the browser session",
    # "did not respond to a heartbeat ping", "Browser connection was closed while running tests"). None of that says anything about the code under test:
    # wait for the heavier steps to finish and run the shard again, up to 4 attempts. A run where
    # any test reported FAIL is never retried, whatever else the log says, so assertion failures and
    # test timeouts fail at once.
    # Each step runs its third of the suite as two halves (shard 2k-1 and 2k of 6), each in a fresh
    # Chromium: one browser over ~220 files kept getting killed near the end of its run.
    : "${shard:?shard}"
    log="$(mktemp)"
    for part in $((shard * 2 - 1)) $((shard * 2)); do
      attempt=1
      until vp run --filter @t3tools/web test --shard "${part}/6" 2>&1 | tee "${log}"; do
        status=${PIPESTATUS[0]}
        lost_browser=false
        if [ "${status}" -eq 137 ]; then
          lost_browser=true
        elif grep -qE 'Failed to connect to the browser session|did not respond to a heartbeat ping|Browser connection was closed while running tests' "${log}"; then
          lost_browser=true
        fi
        if grep -qE '(^|[[:space:]])FAIL[[:space:]]' "${log}"; then lost_browser=false; fi
        if [ "${lost_browser}" != true ] || [ "${attempt}" -ge 4 ]; then
          exit "${status}"
        fi
        echo "rr-ci: test-web shard ${part}/6 lost its browser to load (exit ${status}, attempt ${attempt}/4); retrying in $((attempt * 150))s" >&2
        sleep $((attempt * 150))
        attempt=$((attempt + 1))
      done
    done
    ;;
  test-server)
    node apps/server/node_modules/playwright-core/cli.js install --only-shell chromium
    vp run --filter t3 test --shard "${shard:?shard}/4"
    ;;
  phi-floor)
    node exowatt/check-phi-floor.mjs
    ;;
  build)
    electron
    vp run build:desktop
    node apps/desktop/scripts/verify-preload-bundle.mjs
    node apps/web/node_modules/playwright/cli.js install --only-shell chromium
    node apps/web/scripts/verify-built-boot.ts
    ;;
  release-smoke)
    node scripts/release-smoke.ts
    python3 -B .github/scripts/stage-preview-bundle.test.py
    node --test .github/scripts/check-nightly-release.test.cjs
    ;;
  lint)
    if [ -d .github/pr-assets ] && [ -n "$(ls -A .github/pr-assets)" ]; then
      echo "PR evidence must be uploaded to GitHub, not committed: .github/pr-assets" >&2
      exit 1
    fi
    electron
    vp run knip:check
    vp check
    ;;
  *)
    echo "unknown job: ${job}" >&2
    exit 2
    ;;
esac
