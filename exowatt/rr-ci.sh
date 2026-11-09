#!/usr/bin/env bash
# Roadrunner check bodies (.woodpecker/pr-check.yaml, .woodpecker/ci.yaml). Each runs inside
# ci-dagger's pnpm container after `pnpm install --frozen-lockfile`, as root (Debian, so
# Playwright can apt-install Chromium's libraries). Usage: exowatt/rr-ci.sh <job> [shard]
set -euo pipefail

vp() { pnpm exec vp "$@"; }

# Every package the PR check covers (affected-packages.mjs with a root-level change = all,
# minus mobile/marketing/relay/task-cache). Woodpecker hands Dagger no diff, so a PR runs all.
filters() { echo package.json | node exowatt/affected-packages.mjs | sed -n "s/^$1=//p"; }

# Headless Chromium for browser tests and the built-client boot check: $1 = the package that
# pins Playwright (apps/web/node_modules/playwright or apps/server/node_modules/playwright-core).
chromium() { node "$1/cli.js" install --with-deps --only-shell chromium; }

electron() { vp run --filter @t3tools/desktop ensure:electron; }

case "${1:?job}" in
  typecheck)
    eval "vp run --concurrency-limit 2 $(filters typecheck_filters) typecheck"
    ;;
  test)
    electron
    eval "vp run --parallel --concurrency-limit 2 $(filters test_filters) test"
    ;;
  test-web)
    chromium apps/web/node_modules/playwright
    vp run --filter @t3tools/web test --shard "${2:?shard}/3"
    ;;
  test-server)
    chromium apps/server/node_modules/playwright-core
    vp run --filter t3 test --shard "${2:?shard}/4"
    ;;
  phi-floor)
    node exowatt/check-phi-floor.mjs
    ;;
  build)
    electron
    vp run build:desktop
    node apps/desktop/scripts/verify-preload-bundle.mjs
    chromium apps/web/node_modules/playwright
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
    echo "unknown job: $1" >&2
    exit 2
    ;;
esac
