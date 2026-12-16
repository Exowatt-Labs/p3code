#!/usr/bin/env bash
# Roadrunner check bodies (.woodpecker/pr-check.yaml, .woodpecker/ci.yaml). Each runs inside
# ci-dagger's pnpm container (Debian bookworm, root) after `pnpm install --frozen-lockfile`, except
# phi-floor, fork-features and unaffected, which need no install and also run in a bare node container.
# Root work (system packages) happens first; the job itself then runs as the image's `node`
# user, like a GitHub-hosted runner: several tests assert permission errors that root never gets.
# Usage: exowatt/rr-ci.sh <job> [shard]
set -euo pipefail

job="${1:?job}"
shard="${2:-}"

# The PR's changed files: Woodpecker's CI_PIPELINE_FILES (a JSON list) as PR_FILES, its brackets, quotes
# and commas made spaces by .woodpecker/pr-check.yaml (dagger parses --env as CSV: a comma splits it,
# a bare quote fails the whole call). Unknown
# (manual run, over 500 files, no PR_FILES) = a root-level change, so everything runs.
affected() {
  local files
  files="$(printf '%s' "${PR_FILES:-}" | tr -d '[]' | tr ' ' '\n' | grep .)" || files=package.json
  printf '%s\n' "${files}" | node exowatt/affected-packages.mjs
}
filters() { affected | sed -n "s/^$1=//p"; }

case "${job}" in
  phi-floor) exec node exowatt/check-phi-floor.mjs ;;
  fork-features) exec node exowatt/check-fork-features.mjs ;;
  # pr-check.yaml runs a step's pnpm call only when this fails: exit 0 = the PR touches no package
  # behind <key> (affected-packages.mjs: any, others, server, web).
  unaffected)
    if [ "$(filters "${shard:?key}")" = false ]; then
      echo "rr-ci: this PR changes no ${shard} package; step skipped" >&2
      exit 0
    fi
    echo "rr-ci: this PR changes ${shard} packages; running the step" >&2
    exit 1
    ;;
esac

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
  # Hand the tree to `node`: every file outside node_modules, and every directory (node_modules
  # included), so jobs can create, replace and delete files anywhere. Files inside node_modules
  # stay root's (readable by all): a `chown -R .` over them made the container's overlayfs copy up
  # each one, ~75 s of every pnpm step (3 steps of it on pr-check's critical path).
  # .repos/ (upstream reference checkouts: ~24.5k of the tree's ~35.7k files, 257 MB) is skipped for
  # the same reason: no job reads or writes it (GitHub Actions never even checked it out), yet
  # chowning it copied every file up, still 1.5-4 min before each pnpm step's job started.
  find . -path ./.repos -prune -o -name node_modules -prune -o -exec chown -h node:node {} +
  find . -path ./.repos -prune -o -type d -exec chown node:node {} +
  exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node bash "$0" "$@"
fi

# ---- as node ---------------------------------------------------------------------------------
# The workspace's tools (vp, …) on PATH, as setup-vp put them on GitHub-hosted runners.
export PATH="${PWD}/node_modules/.bin:${PATH}"
# Lets a test skip what only fails on this runner (AntigravityInstallation.test.ts).
export T3_ROADRUNNER_CI=1

electron() { vp run --filter @t3tools/desktop ensure:electron; }

case "${job}" in
  typecheck)
    # Also here, so removing the fork-features step alone does not switch the guard off.
    node exowatt/check-fork-features.mjs
    # Upstream removed per-package typecheck scripts. Check the affected projects directly.
    # Share the 7 GiB runner with two server shards without overlapping compiler heaps.
    export RAYON_NUM_THREADS=2
    filters typecheck_projects | xargs -r -n 1 -t effect-tsgo tsrs --noEmit -p
    ;;
  test)
    f="$(filters test_filters)"
    [ -n "${f}" ] || exit 0
    electron
    eval "vp run --parallel --concurrency-limit 2 ${f} test"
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
