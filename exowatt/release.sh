#!/usr/bin/env bash
# P3 Code release on a Mac: Roadrunner's macOS agent (.woodpecker/release.yaml) or by hand.
#
# A push to exowatt/main builds the merged HEAD on its current upstream base. A manual pipeline
# builds exowatt/main's HEAD, or with UPSTREAM_TAG=<tag> rebases the patch stack onto that
# upstream tag first (FORCE=true rebuilds a stack already on it). Publishes an arm64 DMG + the
# P3 server tarball as a GitHub Release, bumps Exowatt-Labs/homebrew-exowatt, and reports to
# p3-watch (#p3-code Slack).
#
# Env (Woodpecker): CI_* ; secrets GH_TOKEN (exowatt-woodpecker-bot), EXOWATT_MAIN_DEPLOY_KEY
# (deploy key, bypasses the exowatt/main ruleset; a hand run without it pushes with GH_TOKEN,
# which must then be an admin's), P3_WATCH_EVENT_SECRET. Optional: TAP_TOKEN (pushes the cask;
# default GH_TOKEN), RUN_ID/RUN_URL (default: the Woodpecker pipeline), RELEASE_BUILD_LOCK
# (a lock file: on a Mac that runs other builds too, the install and the build wait for it with
# lockf and hold it only while they run, never through Apple's notarization waits).
#
# Signing: exowatt/exo-macsign signs with rcodesign and the Developer ID .p12 file, never a
# keychain. Credentials come from EXO_MACSIGN_P12_BASE64, EXO_MACSIGN_P12_PASSWORD,
# EXO_MACSIGN_ASC_KEY_P8_BASE64, EXO_MACSIGN_ASC_KEY_ID, EXO_MACSIGN_ASC_ISSUER and
# EXO_MACSIGN_TEAM_ID (Woodpecker secrets), else from ~/.config/exowatt-apple-signing
# (EXO_MACSIGN_CONFIG_DIR). The build signs the app (scripts/exowatt-mac-after-sign.ts); after it,
# the app is notarized and stapled inside the DMG, then the DMG is signed, notarized and stapled.
# A release is always signed, and any signing or notarization failure fails it. A DMG check signs
# only when credentials exist.
set -euo pipefail

UPSTREAM_REPO=pingdotgg/t3code
TAP_REPO=Exowatt-Labs/homebrew-exowatt
REPO="${CI_REPO:-Exowatt-Labs/p3code}"
NODE_VERSION="$(jq -r .engines.node package.json)"
RUN_ID="${RUN_ID:-roadrunner-${CI_PIPELINE_NUMBER}}"
RUN_URL="${RUN_URL:-https://cicd.apps.exowatt.com/pipelines/${CI_REPO_ID:-369}/${CI_PIPELINE_NUMBER}}"
REQUESTED_TAG="${UPSTREAM_TAG:-}"
FORCE="${FORCE:-false}"
GH_URL="https://x-access-token:${GH_TOKEN:-}@github.com/${REPO}.git"
TAG=""
CONFLICT=false
export GH_REPO="${REPO}"
# Tokens travel in URLs; never let the macOS keychain credential helper try to store them.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=

git config user.name "exowatt-t3-bot"
git config user.email "software@exowatt.com"

notify() { # event [version] [release_url] [issue_url]
  if [ -z "${P3_WATCH_EVENT_SECRET:-}" ]; then
    echo "P3_WATCH_EVENT_SECRET is not set; not reporting $1" >&2
    return 0
  fi
  jq -n --arg event "$1" --arg run_id "${RUN_ID}" --arg run_url "${RUN_URL}" \
    --arg upstream_tag "${TAG}" --arg version "${2:-}" --arg release_url "${3:-}" \
    --arg issue_url "${4:-}" \
    '{event: $event, run_id: $run_id, run_url: $run_url, upstream_tag: $upstream_tag,
      version: $version, release_url: $release_url, issue_url: $issue_url}
     | with_entries(select(.value != ""))' |
    curl --fail-with-body -sS -X POST --max-time 30 \
      -H "X-Pipeline-Secret: ${P3_WATCH_EVENT_SECRET}" -H "Content-Type: application/json" \
      --data-binary @- "https://p3-watch.apps.exowatt.com/api/pipeline-event" || true
  echo
}
# Release number N in <base>-exowatt.N: one above the highest v*-exowatt.N tag already on the
# repo, whatever its base version or which CI built it (GitHub Actions used run#+2000, Roadrunner
# once pipeline#+1000). No offset to keep in sync, and the updater and Homebrew always move
# forward. Reads `git ls-remote --tags` output; fails when it lists no release tag at all.
next_release_number() {
  awk -F '\t' '
    { ref = $2; sub(/\^\{\}$/, "", ref) }
    ref ~ /^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+-exowatt\.[0-9]+$/ {
      n = ref; sub(/^.*-exowatt\./, "", n); if (n + 0 > max) max = n + 0
    }
    END { if (max == 0) exit 1; print max + 1 }'
}

trap 'status=$?; if [ "${status}" -ne 0 ] && [ "${CONFLICT}" != true ]; then notify build_failed; fi' EXIT

# Runs a heavy step (install, build) under RELEASE_BUILD_LOCK when it is set.
locked() {
  if [ -n "${RELEASE_BUILD_LOCK:-}" ]; then
    /usr/bin/lockf -t 10800 "${RELEASE_BUILD_LOCK}" "$@"
  else
    "$@"
  fi
}

push_main() { # extra git push args...; pushes HEAD to exowatt/main
  if [ -z "${EXOWATT_MAIN_DEPLOY_KEY:-}" ]; then
    # A hand run has no deploy key; an admin's GH_TOKEN bypasses the ruleset too.
    git push "$@" "${GH_URL}" HEAD:exowatt/main
    return
  fi
  local key
  key="$(mktemp)"
  printf '%s\n' "${EXOWATT_MAIN_DEPLOY_KEY:?exowatt_main_deploy_key secret not set}" > "${key}"
  chmod 600 "${key}"
  local status=0
  GIT_SSH_COMMAND="ssh -i ${key} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${key}.hosts -o BatchMode=yes" \
    git push "$@" "git@github.com:${REPO}.git" HEAD:exowatt/main || status=$?
  rm -f "${key}" "${key}.hosts"
  return "${status}"
}

# --- Toolchain (workspace-local: HOME is fresh per workflow) --------------------------------
setup_toolchain() {
  TOOLS="${PWD}/.rr-tools"
  mkdir -p "${TOOLS}"
  NODE_DIST="node-v${NODE_VERSION}-darwin-arm64"
  curl -fsSL --retry 3 -o "${TOOLS}/node.tar.xz" "https://nodejs.org/dist/v${NODE_VERSION}/${NODE_DIST}.tar.xz"
  curl -fsSL --retry 3 "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" |
    grep " ${NODE_DIST}.tar.xz\$" | sed "s| ${NODE_DIST}.tar.xz| ${TOOLS}/node.tar.xz|" | shasum -a 256 -c -
  tar -xJf "${TOOLS}/node.tar.xz" -C "${TOOLS}"
  export PATH="${TOOLS}/${NODE_DIST}/bin:${TOOLS}/npm/bin:${PATH}"
  PNPM_VERSION="$(jq -r '.packageManager | split("@")[1]' package.json)"
  npm install -g --prefix "${TOOLS}/npm" --no-fund --no-audit "pnpm@${PNPM_VERSION}" > /dev/null
  export npm_config_store_dir="${TOOLS}/pnpm-store"
  node --version
  pnpm --version
  cargo --version

  # The desktop graph: desktop + server + web + their workspace deps (no mobile/marketing/infra).
  locked pnpm install --frozen-lockfile --filter=@t3tools/desktop... --filter=t3... --filter=@t3tools/scripts...
}

# --- Signing ---------------------------------------------------------------------------------
# The build's afterSign hook (scripts/exowatt-mac-after-sign.ts) signs with the same exo-macsign.
export EXO_MACSIGN="${PWD}/exowatt/exo-macsign"
SIGNED=false
if [ -n "${EXO_MACSIGN_P12_BASE64:-}" ] ||
  [ -f "${EXO_MACSIGN_CONFIG_DIR:-${HOME}/.config/exowatt-apple-signing}/developer-id-application.p12" ]; then
  # rcodesign: on PATH, in exo-macsign's cache, or downloaded there (pinned, sha256-checked).
  "${EXO_MACSIGN}" doctor > /dev/null 2>&1 || "${EXO_MACSIGN}" install-rcodesign
  "${EXO_MACSIGN}" doctor
  SIGNED=true
elif [ "${DMG_CHECK:-}" != 1 ]; then
  echo "No Developer ID credentials (EXO_MACSIGN_* or ~/.config/exowatt-apple-signing); a release must be signed." >&2
  exit 1
fi
echo "Developer ID signed: ${SIGNED}"

# Notarizes the signed app inside $DMG and staples its ticket there, so the app opens offline
# once copied out. The DMG is opened writable with room for the ticket, the app is submitted from
# it and stapled in place, and the DMG is written back in its own format with electron-builder's
# layout. Runs after the build, so RELEASE_BUILD_LOCK is not held through Apple's wait.
notarize_app_in_dmg() {
  local work format sectors app status=0
  work="$(mktemp -d)"
  format="$(hdiutil imageinfo "${DMG}" 2> /dev/null | awk '$1 == "Format:" { print $2; exit }')"
  hdiutil convert -quiet "${DMG}" -format UDRW -o "${work}/rw.dmg"
  # dmgbuild shrinks the volume to its contents; 10 MB more holds the ticket.
  sectors="$(hdiutil resize -limits "${work}/rw.dmg" | awk 'NR == 1 { print $2 }')"
  hdiutil resize -quiet -sectors "$((sectors + 20480))" "${work}/rw.dmg"
  mkdir "${work}/mnt"
  hdiutil attach -quiet -nobrowse -noautoopen -mountpoint "${work}/mnt" "${work}/rw.dmg"
  app="$(find "${work}/mnt" -maxdepth 1 -name '*.app' | head -1)"
  { "${EXO_MACSIGN}" notarize "${app}" --staple && "${EXO_MACSIGN}" verify "${app}" --notarized; } ||
    status=$?
  rm -rf "${work}/mnt/.fseventsd"
  hdiutil detach -quiet "${work}/mnt"
  [ "${status}" = 0 ] || exit "${status}"
  rm -f "${DMG}"
  if [ "${format}" = UDZO ]; then
    hdiutil convert -quiet "${work}/rw.dmg" -format UDZO -imagekey zlib-level=9 -o "${DMG}"
  else
    hdiutil convert -quiet "${work}/rw.dmg" -format "${format:-UDZO}" -o "${DMG}"
  fi
  rm -rf "${work}"
}

# Builds the arm64 DMG into $DMG. Signed: the build signed the app; here the app is notarized and
# stapled inside the DMG, and the DMG is signed, notarized and stapled.
build_dmg() { # version
  locked env T3CODE_DESKTOP_SIGNED="${SIGNED}" T3CODE_DESKTOP_DMG_ONLY=true T3CODE_DESKTOP_VERSION="$1" \
    T3CODE_DESKTOP_VERBOSE=true pnpm exec vp run dist:desktop:dmg:arm64
  DMG="$(find . -name '*.dmg' -not -path '*/node_modules/*' -not -path './.rr-tools/*' | head -1)"
  [ -n "${DMG}" ] || { echo "No DMG produced by the build." >&2; exit 1; }
  if [ "${SIGNED}" = true ]; then
    notarize_app_in_dmg
    "${EXO_MACSIGN}" sign "${DMG}"
    "${EXO_MACSIGN}" notarize "${DMG}" --staple
    "${EXO_MACSIGN}" verify "${DMG}" --notarized
    # The app as the DMG ships it, ticket included.
    local mnt status=0
    mnt="$(mktemp -d)"
    hdiutil attach -quiet -nobrowse -readonly -mountpoint "${mnt}" "${DMG}"
    "${EXO_MACSIGN}" verify "$(find "${mnt}" -maxdepth 1 -name '*.app' | head -1)" --notarized || status=$?
    hdiutil detach -quiet "${mnt}"
    [ "${status}" = 0 ] || exit "${status}"
  fi
}

# DMG_CHECK=1 (.woodpecker/dmg-check.yaml): build the checked-out commit's DMG, publish nothing.
if [ "${DMG_CHECK:-}" = 1 ]; then
  trap - EXIT
  setup_toolchain
  build_dmg "0.0.0-dev.dmgcheck.${CI_PIPELINE_NUMBER:-local}"
  ls -la "${DMG}"
  exit 0
fi

# --- What to build ------------------------------------------------------------------------
git fetch -q "${GH_URL}" "+refs/heads/exowatt/main:refs/remotes/origin/exowatt/main"
if [ "${CI_PIPELINE_EVENT}" = "push" ]; then
  if ! git merge-base --is-ancestor HEAD origin/exowatt/main; then
    # A rebase already published this change on a new lineage; never publish the old SHA.
    echo "$(git rev-parse HEAD) is no longer on exowatt/main; nothing to release."
    exit 0
  fi
else
  git checkout -q --detach origin/exowatt/main
fi

if [ -n "${REQUESTED_TAG}" ]; then
  TAG="${REQUESTED_TAG}"
else
  # Newest upstream stable/nightly tag already in HEAD's history (origin mirrors no upstream tags).
  while IFS=$'\t' read -r candidate sha; do
    if git cat-file -e "${sha}^{commit}" 2>/dev/null && git merge-base --is-ancestor "${sha}" HEAD; then
      TAG="${candidate}"
      break
    fi
  done < <(
    git ls-remote --tags "https://github.com/${UPSTREAM_REPO}.git" 'refs/tags/v*' |
      awk -F '\t' '{
        tag = $2; sub(/^refs\/tags\//, "", tag); sub(/\^\{\}$/, "", tag)
        if (tag ~ /^v[0-9]+\.[0-9]+\.[0-9]+(-nightly\.[0-9]+\.[0-9]+)?$/) {
          raw = tag; sub(/^v/, "", raw); split(raw, v, /[.-]/)
          printf "%012d.%012d.%012d.%d.%012d.%012d\t%s\t%s\n", v[1], v[2], v[3], (v[4] == ""), v[5], v[6], tag, $1
        }
      }' | LC_ALL=C sort -r | cut -f 2,3
  )
  [ -n "${TAG}" ] || { echo "No upstream stable/nightly tag is an ancestor of HEAD." >&2; exit 1; }
fi
echo "Upstream base: ${TAG}"

REBASED=false
if [ -n "${REQUESTED_TAG}" ]; then
  git fetch -q --no-tags "https://github.com/${UPSTREAM_REPO}.git" "refs/tags/${TAG}:refs/tags/${TAG}"
  if git merge-base --is-ancestor "${TAG}" HEAD; then
    if [ "${FORCE}" != true ]; then
      echo "Already based on ${TAG}; nothing to do."
      exit 0
    fi
    echo "Already based on ${TAG}; forced rebuild of HEAD without rebasing."
  else
    BASE="$(git merge-base HEAD "${TAG}")"
    # --rebase-merges replays exowatt/main's merge topology; a flat rebase conflicts with itself.
    if ! git rebase --rebase-merges --onto "${TAG}" "${BASE}"; then
      git rebase --abort || true
      CONFLICT=true
      ISSUE_URL="$(gh issue create --title "Patch rebase conflict onto ${TAG}" \
        --body "The exowatt/main patch stack does not apply cleanly onto upstream ${TAG}. A maintainer (or the maintainer agent) needs to resolve the conflict and re-run the Roadrunner release (manual pipeline on exowatt/main with UPSTREAM_TAG=${TAG}). Read docs/internals/exowatt-delta.md before resolving. Run: ${RUN_URL}" \
        --label pipeline-conflict || true)"
      notify rebase_conflict "" "" "${ISSUE_URL}"
      exit 1
    fi
    REBASED=true
  fi
fi

notify build_started

setup_toolchain

# A prerelease upstream tag (v0.0.46-nightly.…) releases as 0.0.46-exowatt.N: a -nightly infix
# would sort above later stable builds and the updater would never move to them.
BASEVER="${TAG#v}"
BASEVER="${BASEVER%%-*}"
# Taken right before stamping. Two overlapping releases would pick the same N; the second then
# fails at its tag push (never overwrites) and reports build_failed.
RELEASE_NUMBER="$(git ls-remote --tags "${GH_URL}" 'refs/tags/v*' | next_release_number)" || {
  echo "Could not list existing v*-exowatt.N tags; refusing to guess a release number." >&2
  exit 1
}
RELVER="${BASEVER}-exowatt.${RELEASE_NUMBER}"
node scripts/update-release-package-versions.ts "${RELVER}"

node scripts/exowatt-changelog-finalize.ts --version "${RELVER}" --upstream "${BASEVER}" --date "$(date -u +%F)"
CHANGELOG=apps/web/src/components/exowatt/exowattChangelog.ts
CHANGED=false
if git diff --quiet -- "${CHANGELOG}"; then
  # Mark a rebase push so it does not publish a second release.
  if [ "${REBASED}" = true ]; then
    git commit -q --no-verify --allow-empty -m "exowatt: upstream rebase ${TAG} [skip release]"
  fi
else
  git add "${CHANGELOG}"
  git commit -q --no-verify -m "exowatt: changelog: finalize ${RELVER} [skip release]"
  CHANGED=true
fi

build_dmg "${RELVER}"

# An upstream rebase must be persisted before publication.
if [ "${CI_PIPELINE_EVENT}" != push ] && { [ "${REBASED}" = true ] || [ "${CHANGED}" = true ]; }; then
  push_main --force-with-lease="exowatt/main:$(git rev-parse origin/exowatt/main)"
fi

# --- Publish ---------------------------------------------------------------------------------
OUT="P3-Code-${RELVER}-arm64.dmg"
cp "${DMG}" "${OUT}"
SHA256="$(shasum -a 256 "${OUT}" | awk '{print $1}')"
ASSETS=("${OUT}")
SERVER_TGZ="$(find "$(dirname "${DMG}")" -maxdepth 1 -name 't3-*.tgz' | head -1)"
if [ -n "${SERVER_TGZ}" ]; then
  SERVER_OUT="P3-Code-server-${RELVER}.tgz"
  cp "${SERVER_TGZ}" "${SERVER_OUT}"
  shasum -a 256 "${SERVER_OUT}" > "${SERVER_OUT}.sha256"
  ASSETS+=("${SERVER_OUT}" "${SERVER_OUT}.sha256")
else
  echo "warning: no P3 server tarball next to the DMG; skipping that asset." >&2
fi
PHI_VERSION="$(node exowatt/check-phi-floor.mjs --print)"
# Tag the built checkout (including an unpushed changelog commit), not the branch's newer HEAD.
git tag "v${RELVER}" HEAD
git push -q "${GH_URL}" "refs/tags/v${RELVER}"
gh release create "v${RELVER}" "${ASSETS[@]}" --verify-tag --title "P3 Code ${RELVER}" \
  --notes "$(printf '%s\n\n%s' \
    "Based on upstream ${TAG}. Developer ID signed and notarized internal build; install via the Exowatt Homebrew tap. The P3-Code-server tarball is the server build the desktop installs on SSH remote hosts." \
    "Built for Phi v${PHI_VERSION}. An older Phi is updated automatically on launch; nothing to do by hand.")"

TAP="${TOOLS}/tap"
git clone -q "https://x-access-token:${TAP_TOKEN:-${GH_TOKEN}}@github.com/${TAP_REPO}.git" "${TAP}"
./exowatt/render-cask.sh "${RELVER}" "${SHA256}" "${PHI_VERSION}" > "${TAP}/Casks/p3-code.rb"
git -C "${TAP}" add Casks/p3-code.rb
git -C "${TAP}" -c user.name=exowatt-t3-bot -c user.email=software@exowatt.com commit -q -m "t3-code-exowatt ${RELVER}"
git -C "${TAP}" push -q

# A push run already published its own SHA; a newer merge may have moved main meanwhile.
if [ "${CI_PIPELINE_EVENT}" = push ] && [ "${CHANGED}" = true ]; then
  push_main ||
    echo "warning: exowatt/main moved on; release and cask are published, the changelog rotation was not pushed." >&2
fi

notify release_published "v${RELVER}" "https://github.com/${REPO}/releases/tag/v${RELVER}"
