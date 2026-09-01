#!/bin/bash
# "P3 Code Dev" launcher body. Installed into /Applications/P3 Code Dev.app by
# exowatt/dev-launcher/install.sh; see exowatt/README.md ("Daily-driving the
# dev build").
#
# EVERY launch — cold start, relaunch while running, Dock tile or Spotlight via
# the runtime bundle's shim (apps/desktop/scripts/electron-launcher.mjs) — means
# "pull latest & restart": stop any running dev runner, bring the dedicated
# checkout to the tracked branch, reinstall dependencies only when the lockfile
# changed, then start upstream's `dev:desktop` runner detached from this
# process with logs under ~/Library/Logs/P3 Code Dev/. The result is announced
# with a notification ("updated to <sha> (<n> new merges)" / "up to date @
# <sha>"); an update that cannot be applied is a loud dialog, never a silent
# stale launch. The dev app is pointed at the SAME state as the installed
# production app (T3CODE_HOME=~/.t3 -> ~/.t3/userdata), so threads, projects,
# settings and provider auth are identical. Production and Dev run side by side
# on that state: the server opens SQLite in WAL mode with a busy timeout
# (apps/server/src/persistence/Layers/Sqlite.ts), the dev server is pinned to
# its own ports (T3CODE_DEV_INSTANCE) and the dev Electron has its own bundle id
# and name ("P3 Code (Dev)"), so nothing collides. The only thing worth saying
# when production is up is a schema that moved since its release — announced as
# a notification, never a prompt.
#
# P3_DEV_UPDATE_ONLY=1 (or `--update-only`): fetch/pull/install and report, but
# leave any running dev app alone. Used for verification and for checking what
# a relaunch would pick up.
set -u

APP_NAME="P3 Code Dev"
NOTIFY_TITLE="P3 Dev"
UPDATE_ONLY=0
[ "${P3_DEV_UPDATE_ONLY:-0}" = "1" ] && UPDATE_ONLY=1
for arg in "$@"; do [ "$arg" = "--update-only" ] && UPDATE_ONLY=1; done
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# install.sh writes the checkout location next to this script inside the bundle.
if [ -f "$SCRIPT_DIR/../Resources/p3-code-dev.env" ]; then
  # shellcheck disable=SC1091
  . "$SCRIPT_DIR/../Resources/p3-code-dev.env"
fi
REPO="${P3_DEV_REPO:-$HOME/Developer/p3code-dev}"
BRANCH="${P3_DEV_BRANCH:-exowatt/main}"
T3_HOME="${P3_DEV_T3_HOME:-$HOME/.t3}"
PROD_APP="${P3_DEV_PROD_APP:-/Applications/P3 Code.app}"
PROD_PROCESS_NAME="P3 Code"
# Files whose change since production's release means the dev server will
# migrate the shared database forward while production is still on it.
SCHEMA_PATHS="apps/server/src/persistence/Migrations.ts apps/server/src/persistence/ExowattSchemaPatches.ts"

LOG_DIR="${P3_DEV_LOG_DIR:-$HOME/Library/Logs/$APP_NAME}"
STATE_DIR="${P3_DEV_STATE_DIR:-$HOME/Library/Application Support/$APP_NAME}"
PID_FILE="$STATE_DIR/runner.pid"
LOCK_SHA_FILE="$STATE_DIR/pnpm-lock.sha256"
mkdir -p "$LOG_DIR" "$STATE_DIR"
exec >>"$LOG_DIR/launcher.log" 2>&1

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
notify() {
  log "notify: $1"
  osascript -e "display notification \"$1\" with title \"$NOTIFY_TITLE\"" >/dev/null 2>&1 || true
}
# dialog "text" "Button 1" "Button 2" ... -> prints the chosen button; empty on Cancel.
dialog() {
  local text="$1"; shift
  local buttons="" b
  for b in "$@"; do buttons="${buttons:+$buttons, }\"$b\""; done
  osascript -e "button returned of (display dialog \"$text\" with title \"$APP_NAME\" buttons {$buttons} default button \"${*: -1}\" with icon caution)" 2>/dev/null || true
}
fail() {
  log "ERROR: $1"
  osascript -e "display dialog \"$1\" with title \"$APP_NAME\" buttons {\"Open log\", \"OK\"} default button \"OK\" with icon stop" 2>/dev/null | grep -q "Open log" && open "$LOG_DIR/launcher.log"
  exit 1
}

# Finder launches us with a minimal environment; pick up the login-shell PATH
# (Homebrew, volta, corepack, ...) so git/node/pnpm resolve like in a terminal.
export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"
LOGIN_PATH="$(/bin/zsh -lc 'printf %s "$PATH"' 2>/dev/null || true)"
[ -n "$LOGIN_PATH" ] && export PATH="$LOGIN_PATH:$PATH"

log "launch: repo=$REPO branch=$BRANCH t3home=$T3_HOME"
for tool in git node pnpm perl; do
  command -v "$tool" >/dev/null 2>&1 || fail "'$tool' was not found on PATH. Install it (brew) and relaunch $APP_NAME."
done
[ -d "$REPO/.git" ] || fail "Dev checkout not found at $REPO. Run exowatt/dev-launcher/install.sh from the p3code repo first."

runner_alive() {
  [ -f "$PID_FILE" ] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null)"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

stop_runner() {
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$pid" ]; then
    log "stopping runner pgid $pid"
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 40); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done
    kill -0 "$pid" 2>/dev/null && { kill -KILL -- "-$pid" 2>/dev/null || true; }
  fi
  # dev-electron.mjs' own cleanup keys off this marker; sweep stragglers too.
  pkill -f -- "--t3code-dev-root=$REPO/apps/desktop" 2>/dev/null || true
  pkill -f -- "$REPO/apps/server/dist/bin.mjs" 2>/dev/null || true
  rm -f "$PID_FILE"
}

# 1. Production running alongside is fine (WAL + busy timeout, separate ports and
#    bundle id). Remember it so the schema drift check below can speak up.
PROD_RUNNING=0
pgrep -x "$PROD_PROCESS_NAME" >/dev/null 2>&1 && PROD_RUNNING=1
[ "$PROD_RUNNING" = "1" ] && log "production is running; dev starts alongside it"

# Installed production version -> its release tag, so schema drift since that
# release can be measured against the checkout being launched.
prod_release_tag() {
  local version
  version="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$PROD_APP/Contents/Info.plist" 2>/dev/null || true)"
  [ -n "$version" ] || return 1
  git rev-parse --verify --quiet "refs/tags/v$version^{commit}" >/dev/null 2>&1 || return 1
  printf 'v%s' "$version"
}
# One-line heads-up (never a prompt) when the dev checkout carries schema changes
# production's release does not have: the dev server migrates the shared
# database forward while production keeps using it.
warn_schema_drift() {
  [ "$PROD_RUNNING" = "1" ] || return 0
  local tag
  tag="$(prod_release_tag)" || { log "schema drift check skipped: production release tag not found"; return 0; }
  # shellcheck disable=SC2086
  if ! git diff --quiet "$tag" HEAD -- $SCHEMA_PATHS; then
    log "schema drift: $SCHEMA_PATHS changed since production $tag"
    notify "Heads-up: schema changed since P3 Code $tag; dev migrates the shared state while production runs."
  fi
}

# 2. Already running? A relaunch IS "pull latest & restart" — never just a
#    refocus, so the user can always relaunch to pick up a merge. The runner is
#    stopped before the pull so the old build never lingers on a moved checkout.
if [ "$UPDATE_ONLY" = "0" ]; then
  if runner_alive; then
    log "already running; relaunch = pull latest & restart"
    notify "Restarting on the latest ${BRANCH}…"
  fi
  # Also sweeps a stale pidfile or a runner we lost track of, so nothing from
  # this checkout is still holding the ports before starting again.
  stop_runner
fi

# 3. Bring the checkout to origin/$BRANCH. This checkout is owned by the
#    launcher: it is never a place to keep work, so anything that is not a
#    fast-forward (local commits, e.g. a cherry-pick that was later squash-
#    merged; a different branch) is set aside under refs/p3dev/backup-* and the
#    tree is reset to the remote. Uncommitted edits or an unreachable remote
#    are the user's call, asked loudly — never a silent stale launch.
cd "$REPO" || fail "Cannot cd to $REPO"
BEFORE="$(git rev-parse HEAD)"
short() { git rev-parse --short=7 "$1"; }

# Tags come along so the installed production version can be mapped to its release.
if ! git fetch --quiet --tags origin "$BRANCH"; then
  log "WARN: git fetch origin $BRANCH failed (offline?)"
  notify "Could not reach origin — running current checkout $(short HEAD)."
  if [ "$UPDATE_ONLY" = "0" ]; then
    choice="$(dialog "Could not fetch $BRANCH from origin (offline?). Run the current checkout $(short HEAD) without updating?" "Cancel" "Run current checkout")"
    [ "$choice" = "Run current checkout" ] || { log "cancelled: fetch failed"; exit 0; }
  fi
else
  REMOTE="$(git rev-parse "origin/$BRANCH")"
  CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
  DIRTY="$(git status --porcelain --untracked-files=no)"
  if [ "$BEFORE" = "$REMOTE" ] && [ "$CURRENT_BRANCH" = "$BRANCH" ]; then
    log "up to date at $BEFORE"
    notify "Up to date @ $(short HEAD)"
  elif [ "$CURRENT_BRANCH" = "$BRANCH" ] && git merge-base --is-ancestor "$BEFORE" "$REMOTE" && [ -z "$DIRTY" ]; then
    git merge --quiet --ff-only "origin/$BRANCH" || fail "Fast-forward to origin/$BRANCH failed unexpectedly. See $LOG_DIR/launcher.log"
  else
    reason="local commits"
    [ "$CURRENT_BRANCH" != "$BRANCH" ] && reason="checked out '$CURRENT_BRANCH'"
    choice="Discard & update"
    if [ -n "$DIRTY" ]; then
      choice="$(dialog "The dev checkout at $REPO has uncommitted changes and $reason, so it cannot be updated to origin/$BRANCH ($(short "$REMOTE")). Discard them and update, or run the current checkout $(short HEAD)?" "Cancel" "Run current checkout" "Discard & update")"
      case "$choice" in
        "Discard & update") git stash push --quiet --include-untracked -m "p3dev launcher $(date +%FT%T)" || fail "git stash failed; update aborted." ;;
        "Run current checkout") log "user chose stale run with dirty tree ($reason)"; notify "Running current checkout $(short HEAD) — NOT updated ($reason)." ;;
        *) log "cancelled: dirty tree"; exit 0 ;;
      esac
    fi
    if [ "$choice" = "Discard & update" ]; then
      BACKUP_REF="refs/p3dev/backup-$(date +%Y%m%d-%H%M%S)"
      git update-ref "$BACKUP_REF" "$BEFORE"
      log "diverged ($reason): saved $BEFORE as $BACKUP_REF; resetting to origin/$BRANCH"
      git checkout --quiet -B "$BRANCH" "origin/$BRANCH" || fail "Could not reset $REPO to origin/$BRANCH. Previous HEAD is saved as $BACKUP_REF. See $LOG_DIR/launcher.log"
      notify "Set aside $reason ($(short "$BEFORE")) to follow $BRANCH."
    fi
  fi
  AFTER="$(git rev-parse HEAD)"
  if [ "$BEFORE" != "$AFTER" ]; then
    NEW_MERGES="$(git rev-list --count --first-parent "$BEFORE..$AFTER" 2>/dev/null || echo "?")"
    [ "$NEW_MERGES" = "1" ] && merges_word="merge" || merges_word="merges"
    log "updated $BEFORE -> $AFTER ($NEW_MERGES new $merges_word)"
    notify "Updated to $(short HEAD) ($NEW_MERGES new $merges_word)"
  fi
fi
[ "$UPDATE_ONLY" = "0" ] && warn_schema_drift

# 4. Install dependencies only when the lockfile changed (or never installed).
LOCK_SHA="$(shasum -a 256 pnpm-lock.yaml | cut -d' ' -f1)"
if [ ! -d node_modules ] || [ "$LOCK_SHA" != "$(cat "$LOCK_SHA_FILE" 2>/dev/null)" ]; then
  log "lockfile changed; running pnpm install"
  notify "Installing dependencies (lockfile changed)…"
  if pnpm install --frozen-lockfile >>"$LOG_DIR/install.log" 2>&1; then
    printf '%s\n' "$LOCK_SHA" >"$LOCK_SHA_FILE"
  else
    fail "pnpm install failed. See $LOG_DIR/install.log"
  fi
fi

if [ "$UPDATE_ONLY" = "1" ]; then
  log "update-only: checkout at $(git rev-parse HEAD); not touching the runner"
  exit 0
fi

# 5. Start the desktop dev runner detached, in its own session so the next
#    launch can stop the whole tree by process group.
RUN_LOG="$LOG_DIR/dev-$(date +%Y%m%d-%H%M%S).log"
ln -sfn "$RUN_LOG" "$LOG_DIR/dev-latest.log"
ls -t "$LOG_DIR"/dev-*.log 2>/dev/null | tail -n +11 | xargs rm -f 2>/dev/null || true

# T3CODE_HOME + --home-dir make the base dir explicit, which is what flips both
# the Electron side (DesktopStatePaths) and the server (deriveServerPaths) from
# <base>/dev to <base>/userdata — the production state. T3CODE_DEV_INSTANCE
# pins the dev ports (13773+/5733+ offsets) so they never collide with the
# production server on 3773 or other worktrees' dev runners.
# T3CODE_DESKTOP_KEYCHAIN_APP_NAME makes the dev Electron use the packaged
# app's Keychain item ("t3code Safe Storage") so the encrypted connection
# catalog (remote hosts) and saved environments decrypt (apps/desktop/src/main.ts).
export T3CODE_HOME="$T3_HOME"
export T3CODE_DEV_INSTANCE="${T3CODE_DEV_INSTANCE:-p3code-dev}"
export T3CODE_DESKTOP_KEYCHAIN_APP_NAME="${T3CODE_DESKTOP_KEYCHAIN_APP_NAME:-t3code}"
# The runtime bundle (".electron-runtime/P3 Code (Dev).app") gets its own Dock
# tile and Spotlight entry. Its executable is a shim that, when started outside
# the dev runner, hands off to this launcher app so those paths pull too
# (apps/desktop/scripts/electron-launcher.mjs).
LAUNCHER_APP="$(cd "$SCRIPT_DIR/../.." 2>/dev/null && pwd)"
case "$LAUNCHER_APP" in *.app) export T3CODE_DEV_RELAUNCH_APP="$LAUNCHER_APP" ;; esac
# Short sha shown in the sidebar version label ("P3 dev·<sha>", apps/web/vite.config.ts).
P3_DEV_GIT_SHA="$(git rev-parse --short=7 HEAD)"
export P3_DEV_GIT_SHA
unset ELECTRON_RUN_AS_NODE T3_SERVICE_LAUNCHER_CONTEXT T3_BOOT_SERVICE_UNIT

perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV or die "exec: $!"' -- \
  pnpm exec node scripts/dev-runner.ts dev:desktop --home-dir "$T3_HOME" \
  </dev/null >>"$RUN_LOG" 2>&1 &
RUNNER_PID=$!
printf '%s\n' "$RUNNER_PID" >"$PID_FILE"
log "started runner pid=$RUNNER_PID sha=$P3_DEV_GIT_SHA log=$RUN_LOG"
