#!/bin/bash
# "P3 Code Dev" launcher body. Installed into /Applications/P3 Code Dev.app by
# exowatt/dev-launcher/install.sh; see exowatt/README.md ("Live dev loop").
#
# The dev app runs LIVE off one designated local working tree (the "live
# worktree", ~/Developer/p3code-live by default): the renderer is served by the
# Vite dev server with HMR, the Electron main bundle and the server bundle are
# rebuilt by watchers, so an agent editing files in that tree shows up in the
# running dev window within seconds — no commit, no PR, no build step.
#
# EVERY launch — cold start, relaunch while running, Dock tile or Spotlight via
# the runtime bundle's shim (apps/desktop/scripts/electron-launcher.mjs) —
# stops any running dev runner and starts again on whatever the live worktree
# holds. If the tree is clean and behind its upstream it is fast-forwarded
# first; a dirty tree or local commits are work in progress and are run AS IS —
# never reset, never stashed, never asked about. The result is one notification:
# "P3 Dev live · <sha> (+N uncommitted files, +M local commits)". Logs go to
# ~/Library/Logs/P3 Code Dev/. The only hard stops are missing tools or a
# failed dependency install.
#
# The dev app is pointed at the SAME state as the installed production app
# (T3CODE_HOME=~/.t3 -> ~/.t3/userdata), so threads, projects, settings and
# provider auth are identical. Production and Dev run side by side on that
# state: the server opens SQLite in WAL mode with a busy timeout
# (apps/server/src/persistence/Layers/Sqlite.ts), the dev server is pinned to
# its own ports (T3CODE_DEV_INSTANCE) and the dev Electron has its own bundle id
# and name ("P3 Code (Dev)"), so nothing collides. The only thing worth saying
# when production is up is a schema that moved since its release — announced as
# a notification, never a prompt.
#
# P3_DEV_UPDATE_ONLY=1 (or `--update-only`): fetch/fast-forward/install and
# report, but leave any running dev app alone.
set -u

APP_NAME="P3 Code Dev"
NOTIFY_TITLE="P3 Dev"
UPDATE_ONLY=0
[ "${P3_DEV_UPDATE_ONLY:-0}" = "1" ] && UPDATE_ONLY=1
for arg in "$@"; do [ "$arg" = "--update-only" ] && UPDATE_ONLY=1; done
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# install.sh writes the worktree location next to this script inside the bundle.
if [ -f "$SCRIPT_DIR/../Resources/p3-code-dev.env" ]; then
  # shellcheck disable=SC1091
  . "$SCRIPT_DIR/../Resources/p3-code-dev.env"
fi
REPO="${P3_DEV_REPO:-$HOME/Developer/p3code-live}"
# Fallback upstream when the checked-out branch has no tracking branch.
BRANCH="${P3_DEV_BRANCH:-exowatt/main}"
T3_HOME="${P3_DEV_T3_HOME:-$HOME/.t3}"
PROD_APP="${P3_DEV_PROD_APP:-/Applications/P3 Code.app}"
PROD_PROCESS_NAME="P3 Code"
# Files whose change since production's release means the dev server will
# migrate the shared database forward while production is still on it.
SCHEMA_PATHS="apps/server/src/persistence/Migrations.ts apps/server/src/persistence/ExowattSchemaPatches.ts apps/server/src/persistence/ExowattMigrations.ts"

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

log "launch: repo=$REPO t3home=$T3_HOME"
for tool in git node pnpm perl; do
  command -v "$tool" >/dev/null 2>&1 || fail "'$tool' was not found on PATH. Install it (brew) and relaunch $APP_NAME."
done
# `.git` is a file in a linked worktree, so ask git rather than testing for a directory.
git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "Live worktree not found at $REPO. Run exowatt/dev-launcher/install.sh from the p3code repo first."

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
# release can be measured against the tree being launched.
prod_release_tag() {
  local version
  version="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$PROD_APP/Contents/Info.plist" 2>/dev/null || true)"
  [ -n "$version" ] || return 1
  git rev-parse --verify --quiet "refs/tags/v$version^{commit}" >/dev/null 2>&1 || return 1
  printf 'v%s' "$version"
}
# One-line heads-up (never a prompt) when the live tree carries schema changes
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

# 2. Already running? A relaunch restarts on the current tree — never just a
#    refocus. The runner is stopped before the fast-forward so the old bundles
#    never linger on a moved tree.
if [ "$UPDATE_ONLY" = "0" ]; then
  runner_alive && log "already running; relaunch = restart on the live worktree"
  # Also sweeps a stale pidfile or a runner we lost track of, so nothing from
  # this tree is still holding the ports before starting again.
  stop_runner
fi

# 3. Fast-forward the live worktree to its upstream — but only when it is
#    clean and strictly behind. Anything else (uncommitted edits, untracked
#    files, local commits, a detached HEAD) is an agent's or the user's work in
#    progress: it is run exactly as it is, and the notification says so.
cd "$REPO" || fail "Cannot cd to $REPO"
short() { git rev-parse --short=7 "$1"; }

UPSTREAM="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)"
if [ -z "$UPSTREAM" ]; then
  UPSTREAM="origin/$BRANCH"
  log "no tracking branch; using $UPSTREAM"
fi
UPSTREAM_REMOTE="${UPSTREAM%%/*}"
UPSTREAM_REF="${UPSTREAM#*/}"

status_suffix() {
  # "(+N uncommitted files, +M local commits)" — empty when the tree is clean
  # and not ahead of its upstream.
  local dirty ahead parts=""
  dirty="$(git status --porcelain | wc -l | tr -d ' ')"
  ahead="$(git rev-list --count "$UPSTREAM..HEAD" 2>/dev/null || echo 0)"
  if [ "$dirty" != "0" ]; then
    [ "$dirty" = "1" ] && parts="+1 uncommitted file" || parts="+$dirty uncommitted files"
  fi
  if [ "$ahead" != "0" ]; then
    [ "$ahead" = "1" ] && parts="${parts:+$parts, }+1 local commit" || parts="${parts:+$parts, }+$ahead local commits"
  fi
  [ -n "$parts" ] && printf ' (%s)' "$parts"
}

BEFORE="$(git rev-parse HEAD)"
OFFLINE=""
# Tags come along so the installed production version can be mapped to its release.
if ! git fetch --quiet --tags "$UPSTREAM_REMOTE" "$UPSTREAM_REF"; then
  log "WARN: git fetch $UPSTREAM_REMOTE $UPSTREAM_REF failed (offline?)"
  OFFLINE=" · offline"
elif [ "$BEFORE" = "$(git rev-parse "$UPSTREAM")" ]; then
  log "up to date with $UPSTREAM at $BEFORE"
elif [ -z "$(git status --porcelain)" ] \
  && [ "$(git rev-parse --abbrev-ref HEAD)" != "HEAD" ] \
  && git merge-base --is-ancestor HEAD "$UPSTREAM"; then
  if git merge --quiet --ff-only "$UPSTREAM"; then
    NEW_MERGES="$(git rev-list --count --first-parent "$BEFORE..HEAD" 2>/dev/null || echo "?")"
    log "fast-forwarded $BEFORE -> $(git rev-parse HEAD) ($NEW_MERGES new merges from $UPSTREAM)"
  else
    log "WARN: fast-forward to $UPSTREAM failed; running $BEFORE as is"
  fi
else
  log "not fast-forwarding: tree is dirty, ahead of, or detached from $UPSTREAM; running as is"
fi
SUFFIX="$(status_suffix)"
notify "P3 Dev live · $(short HEAD)${SUFFIX}${OFFLINE}"
[ "$UPDATE_ONLY" = "0" ] && warn_schema_drift

# 4. Install dependencies only when the lockfile changed (or never installed).
#    Non-interactive on purpose: without a TTY pnpm must never wait on a prompt
#    (e.g. "purge node_modules?") — the app would look hung. Deliberately NOT
#    CI=true: pnpm 11 records the install's settings in node_modules, and a
#    CI-mode install differs from what `pnpm exec` later expects, so every run
#    (both watchers at once) re-installed "+3 packages" and raced each other.
LOCK_SHA="$(shasum -a 256 pnpm-lock.yaml | cut -d' ' -f1)"
if [ ! -d node_modules ] || [ "$LOCK_SHA" != "$(cat "$LOCK_SHA_FILE" 2>/dev/null)" ]; then
  log "lockfile changed; running pnpm install"
  notify "Installing dependencies (lockfile changed)…"
  if pnpm install --frozen-lockfile --config.confirmModulesPurge=false </dev/null >>"$LOG_DIR/install.log" 2>&1; then
    printf '%s\n' "$LOCK_SHA" >"$LOCK_SHA_FILE"
  else
    fail "pnpm install failed. See $LOG_DIR/install.log"
  fi
fi

if [ "$UPDATE_ONLY" = "1" ]; then
  log "update-only: worktree at $(git rev-parse HEAD); not touching the runner"
  exit 0
fi

# 5. Start the dev processes detached, in their own session so the next launch
#    can stop the whole tree by process group:
#      - upstream's `dev:desktop` runner: Vite dev server (renderer HMR) +
#        `vp pack --watch` for the Electron main/preload bundles, which
#        restarts Electron when they change (apps/desktop/scripts/dev-electron.mjs);
#      - `vp pack --watch` in apps/server, so a server edit rewrites
#        apps/server/dist/bin.mjs and dev-electron.mjs restarts Electron, which
#        respawns the backend from the fresh bundle.
#    T3CODE_DESKTOP_LIVE=1 tells the desktop `dev` task to skip its one-shot
#    `t3#build` dependency (a full production web build + server bundle): the
#    watcher above owns the server bundle, and the renderer comes from Vite.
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
export T3CODE_DESKTOP_LIVE=1
# Chrome DevTools Protocol on loopback (apps/desktop/scripts/dev-electron.mjs),
# so an agent that just edited the live worktree can verify the running window
# (http://127.0.0.1:<port>/json, Runtime.evaluate, Page.captureScreenshot)
# without touching the user's screen. Set P3_DEV_REMOTE_DEBUGGING_PORT=0 to disable.
REMOTE_DEBUGGING_PORT="${P3_DEV_REMOTE_DEBUGGING_PORT:-9333}"
[ "$REMOTE_DEBUGGING_PORT" != "0" ] && export T3CODE_DESKTOP_REMOTE_DEBUGGING_PORT="$REMOTE_DEBUGGING_PORT"
# The runtime bundle (".electron-runtime/P3 Code (Dev).app") gets its own Dock
# tile and Spotlight entry. Its executable is a shim that, when started outside
# the dev runner, hands off to this launcher app so those paths restart too
# (apps/desktop/scripts/electron-launcher.mjs).
LAUNCHER_APP="$(cd "$SCRIPT_DIR/../.." 2>/dev/null && pwd)"
case "$LAUNCHER_APP" in *.app) export T3CODE_DEV_RELAUNCH_APP="$LAUNCHER_APP" ;; esac
# Short sha shown in the sidebar version label ("P3 dev·<sha>", apps/web/vite.config.ts).
P3_DEV_GIT_SHA="$(git rev-parse --short=7 HEAD)"
export P3_DEV_GIT_SHA
unset ELECTRON_RUN_AS_NODE T3_SERVICE_LAUNCHER_CONTEXT T3_BOOT_SERVICE_UNIT
# pnpm 11 re-verifies (and reinstalls) dependencies before every `pnpm exec`;
# two of them starting at once race in node_modules and one dies. The launcher
# already installed above, so both skip it. (The `--config.` flag is the only
# form pnpm honours here; npm_config_verify_deps_before_run is ignored.)
perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV or die "exec: $!"' -- \
  bash -c '
    (cd apps/server && exec pnpm --config.verifyDepsBeforeRun=false exec vp pack --watch) >"$1" 2>&1 &
    exec pnpm --config.verifyDepsBeforeRun=false exec node scripts/dev-runner.ts dev:desktop --home-dir "$2"
  ' p3-code-dev-run "$LOG_DIR/server-watch.log" "$T3_HOME" \
  </dev/null >>"$RUN_LOG" 2>&1 &
RUNNER_PID=$!
printf '%s\n' "$RUNNER_PID" >"$PID_FILE"
log "started runner pid=$RUNNER_PID sha=$P3_DEV_GIT_SHA log=$RUN_LOG server-watch=$LOG_DIR/server-watch.log"
