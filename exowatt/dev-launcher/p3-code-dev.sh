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
# The dev app runs on a SNAPSHOT of the installed production app's state, taken
# fresh on every launch: ~/.t3/userdata is copied into the dev base dir
# (~/.t3-p3-dev by default, T3CODE_HOME -> <base>/userdata), so threads,
# projects, settings and provider auth match production at launch time. A
# server holds an exclusive ownership lock on its state directory
# (apps/server/src/serverOwnership.ts), so dev cannot open production's
# directory while production runs; on its own copy it never contends with it,
# and a schema migration in the live tree only ever touches the copy. Dev's own
# changes last until the next launch replaces the copy. The dev server is
# pinned to its own ports (T3CODE_DEV_INSTANCE) and the dev Electron has its own
# bundle id and name ("P3 Code (Dev)"), so nothing collides.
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
# Production's T3 home, snapshotted on each launch, and dev's own base dir.
PROD_T3_HOME="${P3_DEV_PROD_T3_HOME:-$HOME/.t3}"
T3_HOME="${P3_DEV_T3_HOME:-$HOME/.t3-p3-dev}"
PROD_PROCESS_NAME="P3 Code"
# Rows that make a server act on its own (scheduled tasks, pending effects and
# launches, provider runtime, sessions). They are cleared in the copy so the
# dev server never repeats work production already owns: upstream's
# migrate-dev-db set (apps/server/scripts/migrate-dev-db.ts) plus the webhook
# tables that reference scheduled_tasks, which survive here because foreign
# keys are off in this sqlite3 session (pending rows carry a task to run).
SIDE_EFFECT_TABLES="scheduled_tasks scheduled_task_webhook_pending scheduled_task_webhook_replay_keys orchestration_v2_effect_outbox orchestration_v2_thread_launch_workflows orchestration_command_receipts provider_session_runtime auth_sessions auth_pairing_links"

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

log "launch: repo=$REPO t3home=$T3_HOME snapshot-of=$PROD_T3_HOME"
for tool in git node pnpm perl rsync sqlite3; do
  command -v "$tool" >/dev/null 2>&1 || fail "'$tool' was not found on PATH. Install it (brew) and relaunch $APP_NAME."
done
# `.git` is a file in a linked worktree, so ask git rather than testing for a directory.
git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "Live worktree not found at $REPO. Run exowatt/dev-launcher/install.sh from the p3code repo first."
mkdir -p "$T3_HOME" || fail "Cannot create the dev base dir $T3_HOME."
[ "$(cd "$T3_HOME" && pwd -P)" != "$(cd "$PROD_T3_HOME" 2>/dev/null && pwd -P)" ] \
  || fail "P3_DEV_T3_HOME ($T3_HOME) is production's T3 home. Dev needs its own base dir; it starts from a copy of production's state."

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

# 1. Production running alongside is fine: dev runs on its own copy of the
#    state, on its own ports and bundle id.
pgrep -x "$PROD_PROCESS_NAME" >/dev/null 2>&1 && log "production is running; dev starts alongside it"

# Copies production's state directory into dev's, replacing the previous copy.
# Called only while no dev server runs. SQLite databases go through the online
# backup API (`sqlite3 .backup`): a consistent page-level snapshot taken under
# a read transaction, so production keeps writing (WAL) while it runs and no
# half-written page or stale -wal from a plain file copy can reach dev. It is
# a straight page copy, faster than VACUUM INTO on a large database. Logs and
# the running server's own records (server-runtime.json, the ownership lock)
# stay dev's own. Attachments and browser artifacts are cloned (APFS
# copy-on-write) the first time, then kept in step by rsync.
snapshot_production_state() {
  local src="$PROD_T3_HOME/userdata" dst="$T3_HOME/userdata" dir db name tmp tables sql table
  if [ ! -d "$src" ]; then
    log "no production state at $src; dev starts on its own state"
    return 0
  fi
  mkdir -p "$dst" || fail "Cannot create $dst."
  for dir in attachments browser-artifacts; do
    if [ -d "$src/$dir" ] && [ ! -e "$dst/$dir" ]; then
      cp -cRp "$src/$dir" "$dst/$dir" 2>/dev/null || rm -rf "$dst/$dir"
    fi
  done
  rsync -a --delete \
    --exclude='/logs/' --exclude='/server-runtime.json' --exclude='/server-owner.sqlite*' \
    --exclude='*.sqlite' --exclude='*.sqlite-wal' --exclude='*.sqlite-shm' \
    --exclude='*.sqlite-journal' --exclude='/.*.snapshot' \
    "$src/" "$dst/" || fail "Could not copy production state from $src. See $LOG_DIR/launcher.log"
  for db in "$src"/*.sqlite; do
    [ -f "$db" ] || continue
    name="$(basename "$db")"
    [ "$name" = "server-owner.sqlite" ] && continue
    tmp="$dst/.$name.snapshot"
    rm -f "$tmp"
    if ! sqlite3 -readonly "$db" ".timeout 10000" ".backup '$tmp'"; then
      rm -f "$tmp"
      fail "Could not snapshot $db. See $LOG_DIR/launcher.log"
    fi
    # A -wal left by the previous dev run belongs to the old copy; replaying
    # it onto the new one would corrupt it.
    rm -f "$dst/$name-wal" "$dst/$name-shm" "$dst/$name-journal"
    mv -f "$tmp" "$dst/$name" || fail "Could not install the snapshot of $name."
  done
  db="$dst/statev2.sqlite"
  if [ -f "$db" ]; then
    tables="$(sqlite3 "$db" "SELECT name FROM sqlite_master WHERE type = 'table'")"
    sql=""
    for table in $SIDE_EFFECT_TABLES; do
      printf '%s\n' "$tables" | grep -qx "$table" && sql="$sql DELETE FROM \"$table\";"
    done
    if [ -n "$sql" ]; then
      sqlite3 "$db" "BEGIN IMMEDIATE; $sql COMMIT;" || fail "Could not prepare the dev copy of $db."
    fi
  fi
  # Runs that were live in production when the copy was taken must not be
  # resumed by dev: upstream's restart continuation would start a second agent
  # on the same thread and repo. Idle compaction would likewise send `/compact`
  # turns to threads production owns. Turn both off in the copy, including any
  # per-project or per-provider-instance override.
  if [ -f "$dst/settings.json" ]; then
    node -e '
      const fs = require("fs"), file = process.argv[1];
      const settings = JSON.parse(fs.readFileSync(file, "utf8"));
      const strip = (value) => {
        if (!value || typeof value !== "object") return;
        delete value.continueThreadsAfterServerUpdate;
        delete value.idleCompaction;
        delete value.compactIdleThreads;
        Object.values(value).forEach(strip);
      };
      strip(settings);
      settings.continueThreadsAfterServerUpdate = false;
      settings.idleCompaction = "off";
      settings.compactIdleThreads = false;
      fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
    ' "$dst/settings.json" || fail "Could not prepare the dev copy of settings.json."
  fi
  log "snapshot: $src -> $dst"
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

# 4. Install dependencies only when the lockfile changed (or never installed).
#    Non-interactive on purpose: without a TTY pnpm must never wait on a prompt
#    (e.g. "purge node_modules?") — the app would look hung. Deliberately NOT
#    CI=true: pnpm 11+ records the install's settings in node_modules, and a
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

# 5. Fresh copy of production's state for this run (the runner was stopped above).
snapshot_production_state

# 6. Start the dev processes detached, in their own session so the next launch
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
# <base>/dev to <base>/userdata — the snapshot taken above. T3CODE_DEV_INSTANCE
# pins the dev ports (13773+/5733+ offsets) so they never collide with the
# production server on 3773 or other worktrees' dev runners.
# T3CODE_DESKTOP_KEYCHAIN_APP_NAME makes the dev Electron use the packaged
# app's Keychain item ("t3code Safe Storage") so the copied encrypted connection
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
# pnpm 11+ re-verifies (and reinstalls) dependencies before every `pnpm exec`;
# two of them starting at once race in node_modules and one dies. The launcher
# already installed above, so both skip it. (The `--config.` flag is the only
# form pnpm honours here; npm_config_verify_deps_before_run is ignored. Re-checked
# on pnpm 12.14: still on by default, and this flag still skips it.)
perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV or die "exec: $!"' -- \
  bash -c '
    (cd apps/server && exec pnpm --config.verifyDepsBeforeRun=false exec vp pack --watch) >"$1" 2>&1 &
    exec pnpm --config.verifyDepsBeforeRun=false exec node scripts/dev-runner.ts dev:desktop --home-dir "$2"
  ' p3-code-dev-run "$LOG_DIR/server-watch.log" "$T3_HOME" \
  </dev/null >>"$RUN_LOG" 2>&1 &
RUNNER_PID=$!
printf '%s\n' "$RUNNER_PID" >"$PID_FILE"
log "started runner pid=$RUNNER_PID sha=$P3_DEV_GIT_SHA log=$RUN_LOG server-watch=$LOG_DIR/server-watch.log"
