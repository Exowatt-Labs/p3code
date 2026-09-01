#!/bin/bash
# "P3 Code Dev" launcher body. Installed into /Applications/P3 Code Dev.app by
# exowatt/dev-launcher/install.sh; see exowatt/README.md ("Daily-driving the
# dev build").
#
# Each launch: fast-forward the dedicated checkout to the tracked branch,
# reinstall dependencies only when the lockfile changed, then start upstream's
# `dev:desktop` runner detached from this process with logs under
# ~/Library/Logs/P3 Code Dev/. The dev app is pointed at the SAME state as the
# installed production app (T3CODE_HOME=~/.t3 -> ~/.t3/userdata), so threads,
# projects, settings and provider auth are identical. Production and Dev must
# not run at the same time against that database, so a running production app
# is detected and the user is asked to quit it first.
set -u

APP_NAME="P3 Code Dev"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# install.sh writes the checkout location next to this script inside the bundle.
if [ -f "$SCRIPT_DIR/../Resources/p3-code-dev.env" ]; then
  # shellcheck disable=SC1091
  . "$SCRIPT_DIR/../Resources/p3-code-dev.env"
fi
REPO="${P3_DEV_REPO:-$HOME/Developer/p3code-dev}"
BRANCH="${P3_DEV_BRANCH:-exowatt/main}"
T3_HOME="${P3_DEV_T3_HOME:-$HOME/.t3}"
PROD_BUNDLE_ID="com.exowatt.p3code"
PROD_PROCESS_NAME="P3 Code"

LOG_DIR="$HOME/Library/Logs/$APP_NAME"
STATE_DIR="$HOME/Library/Application Support/$APP_NAME"
PID_FILE="$STATE_DIR/runner.pid"
LOCK_SHA_FILE="$STATE_DIR/pnpm-lock.sha256"
mkdir -p "$LOG_DIR" "$STATE_DIR"
exec >>"$LOG_DIR/launcher.log" 2>&1

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
notify() { osascript -e "display notification \"$1\" with title \"$APP_NAME\"" >/dev/null 2>&1 || true; }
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

# 1. Never run alongside the production app: both would open ~/.t3/userdata.
# P3_DEV_ALLOW_PRODUCTION=1 skips the check (debugging only; two servers on one
# SQLite state dir is not a supported mode).
if [ "${P3_DEV_ALLOW_PRODUCTION:-0}" != "1" ] && pgrep -x "$PROD_PROCESS_NAME" >/dev/null 2>&1; then
  choice="$(dialog "P3 Code (production) is running. $APP_NAME uses the same threads, projects and settings and cannot run alongside it. Quit P3 Code and start $APP_NAME?" "Cancel" "Quit P3 Code & continue")"
  [ "$choice" = "Quit P3 Code & continue" ] || { log "cancelled: production running"; exit 0; }
  osascript -e "tell application id \"$PROD_BUNDLE_ID\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 1 60); do pgrep -x "$PROD_PROCESS_NAME" >/dev/null 2>&1 || break; sleep 0.5; done
  pgrep -x "$PROD_PROCESS_NAME" >/dev/null 2>&1 && fail "P3 Code did not quit. Quit it manually and relaunch $APP_NAME."
  log "production quit"
fi

# 2. Already running? Offer to bring it forward or pull & restart.
# A runner whose Electron window was ⌘Q'd keeps its vite/server children alive
# but has nothing to show; treat that (and a stray Electron relaunched from the
# Dock tile, which bypasses this script) as a stale run and start fresh.
if runner_alive && ! pgrep -f -- "--t3code-dev-root=$REPO/apps/desktop" >/dev/null; then
  log "runner alive without an Electron window; restarting"
  stop_runner
fi
if runner_alive; then
  choice="$(dialog "$APP_NAME is already running." "Cancel" "Show" "Pull latest & restart")"
  case "$choice" in
    "Show")
      # Not `open -a <runtime bundle>`: LaunchServices does not know the
      # dev-electron-spawned process and would start a second instance.
      pid="$(pgrep -f -- "--t3code-dev-root=$REPO/apps/desktop" | head -1)"
      [ -n "$pid" ] && osascript -e "tell application \"System Events\" to set frontmost of (first process whose unix id is $pid) to true" >/dev/null 2>&1
      exit 0 ;;
    "Pull latest & restart") stop_runner ;;
    *) exit 0 ;;
  esac
else
  # Stale pidfile or a runner we lost track of: make sure nothing from this
  # checkout is still holding the ports before starting again.
  stop_runner
fi

# 3. Fast-forward to the tracked branch. A failure (offline, local edits) is
#    not fatal: run whatever is checked out and tell the user.
cd "$REPO" || fail "Cannot cd to $REPO"
BEFORE="$(git rev-parse HEAD)"
if git fetch --quiet origin "$BRANCH" && git pull --quiet --ff-only origin "$BRANCH"; then
  AFTER="$(git rev-parse HEAD)"
  if [ "$BEFORE" != "$AFTER" ]; then
    log "updated $BEFORE -> $AFTER"
    notify "Updated to $(git log -1 --format='%h %s' | cut -c1-80)"
  else
    log "already up to date at $AFTER"
  fi
else
  log "WARN: git pull --ff-only failed; running current checkout $BEFORE"
  notify "Could not fast-forward $BRANCH; running the current checkout."
fi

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

# 5. Start the desktop dev runner detached, in its own session so a later
#    "Pull latest & restart" can stop the whole tree by process group.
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
unset ELECTRON_RUN_AS_NODE T3_SERVICE_LAUNCHER_CONTEXT T3_BOOT_SERVICE_UNIT

perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV or die "exec: $!"' -- \
  pnpm exec node scripts/dev-runner.ts dev:desktop --home-dir "$T3_HOME" \
  </dev/null >>"$RUN_LOG" 2>&1 &
RUNNER_PID=$!
printf '%s\n' "$RUNNER_PID" >"$PID_FILE"
log "started runner pid=$RUNNER_PID log=$RUN_LOG"
notify "Starting dev build at $(git log -1 --format=%h)…"
