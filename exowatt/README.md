# P3 Code (Exowatt T3 Code Distro)

This repo is Exowatt's internal distribution of
[T3 Code](https://github.com/pingdotgg/t3code), branded **P3 Code**.

## How it works

- `exowatt/main` = an upstream stable or nightly tag + a small, ordered patch
  stack (every Exowatt change is its own commit on top of the tag).
- The Roadrunner release pipeline ([`.woodpecker/release.yaml`](../.woodpecker/release.yaml),
  body [`release.sh`](release.sh)) runs on the Roadrunner macOS agent (host being replaced),
  selected by label only (`platform: darwin/arm64`, `tier: macos`). Its push trigger is off
  since 2026-11-12 (no macOS agent; manual `RELEASE=1` only). With it on, it builds every eligible
  push to `exowatt/main` from that exact commit without a rebase (docs/CI-only pushes and the
  release bot's own `exowatt: changelog: finalize …` / `[skip release]` commits are skipped).
  Rebasing onto a new upstream tag is manual only: run the pipeline on `exowatt/main` with
  `RELEASE=1` and `UPSTREAM_TAG=<tag>` (there is no scheduled stable rebase since 2026-10-07),
  while `RELEASE=1` alone builds HEAD as-is. Rebase conflicts abort the run and open a
  `pipeline-conflict` issue for the maintainer agent; a base move the pipeline cannot rebase is
  resolved locally and pushed (see
  [Exowatt P3 releases](../docs/operations/release.md#exowatt-p3-releases)). Every build
  publishes an arm64 DMG `P3-Code-<version>-arm64.dmg` (always Developer ID signed, notarized
  and stapled by [`exo-macsign`](./exo-macsign), never a keychain) and the server
  tarball `P3-Code-server-<version>.tgz` as a GitHub Release `v<upstream-base>-exowatt.<N>`,
  bumps the cask in `Exowatt-Labs/homebrew-exowatt` and reports to p3-watch (`#p3-code`). `N`
  is one above the highest existing `v*-exowatt.N` tag, so versions only move forward whichever
  CI built the last one (GitHub Actions built up to `0.1.8-exowatt.2232`). Upstream nightly
  tags contribute their `X.Y.Z` base, not the nightly suffix. While Roadrunner has no macOS
  agent, the same `release.sh` runs by hand on a Mac, signing from
  `~/.config/exowatt-apple-signing`
  ([Exowatt P3 releases](../docs/operations/release.md#exowatt-p3-releases)).

## Installing

```sh
export HOMEBREW_GITHUB_API_TOKEN=$(gh auth token)
brew tap exowatt-labs/exowatt https://github.com/Exowatt-Labs/homebrew-exowatt.git
brew trust exowatt-labs/exowatt
brew install --cask p3-code
```

Updates: `brew upgrade --cask p3-code`.

## Sign in with Exowatt

P3 shows **Sign in with Exowatt** out of the box: with no managed policy (the Homebrew cask
installs none) it signs in to P3 Cloud, `https://p3cloud.apps.exowatt.com`
(`BUILT_IN_ORG_SIGN_IN` in `apps/server/src/orgSignIn/OrgSignInController.ts`;
[docs/user/managed-policy.md](../docs/user/managed-policy.md#sign-in-with-your-organization)).
[`managed-policy.json`](managed-policy.json) names the same server, for machines that get a
policy at `/Library/Application Support/T3Code/policy.json`. A policy's own
`organization.connectUrl` replaces it, and `"connectUrl": ""` turns sign-in off. To try it on
a dev build, point `T3CODE_DEV_MANAGED_POLICY_PATH` at a copy with `connectUrl` set to a local
P3 Cloud.

## Live dev loop

Dev changes are not batched, built or PR'd to be seen. **P3 Code Dev** runs
live off ONE designated local working tree — the **live worktree** at
`~/Developer/p3code-live` (local branch `live`, tracking `exowatt/main`; it is
a `git worktree` of the main clone, but a plain clone works too) — with hot
reload, so an edit saved in that tree shows up in the running dev window within
seconds, without a commit or a PR. Install the launcher (blueprint icon) next to
the production app:

```sh
bash exowatt/dev-launcher/install.sh   # --repo DIR --branch NAME to override
```

It creates `/Applications/P3 Code Dev.app` (bundle id `com.exowatt.p3code.dev`)
and clones the live worktree if the directory does not exist yet.

Rules of the road:

- **UI / visual agents edit the live worktree directly** — one visual agent at
  a time, so the window always shows one coherent change.
- **Backend / pipeline agents keep their own worktrees and open PRs** as usual;
  the live worktree is for things you need to see.
- When the user approves a visual change it is **committed from the live
  worktree and opened as an `exowatt:` PR** (several approved tweaks can be
  batched into one PR). Once merged, the next launch fast-forwards the clean
  tree onto `exowatt/main`.

**Every launch** — Spotlight, Finder, the launcher's Dock tile, or the running
app's own Dock tile (the runtime bundle's executable hands off to the launcher
when started outside the dev runner) — is "restart on the live worktree":

1. runs alongside the production app if it is running — no prompt (see below);
2. stops the dev runner if one is running (a relaunch never just refocuses);
3. if the worktree is **clean and behind** its upstream, fast-forwards it. If
   it is **dirty or has local commits, it is run exactly as it is** — never
   reset, stashed or asked about. Either way one notification says what is
   running: `P3 Dev live · <sha> (+N uncommitted files, +M local commits)`
   (`· offline` when the upstream could not be fetched).
   `pnpm install --frozen-lockfile` runs, non-interactively, only when
   `pnpm-lock.yaml` changed;
4. copies production's state (`userdata` under `~/.t3`, `P3_DEV_PROD_T3_HOME`) into
   the dev base dir (`~/.t3-p3-dev`, `P3_DEV_T3_HOME`; the launcher refuses to
   start if the two resolve to the same directory), replacing the previous copy,
   and starts the dev processes detached with `T3CODE_HOME` and `--home-dir`
   pointing there (state in `~/.t3-p3-dev/userdata`), so the dev app
   opens on the production threads, projects, settings, providers and remote
   hosts as they were at launch (Keychain item `t3code Safe Storage` via
   `T3CODE_DESKTOP_KEYCHAIN_APP_NAME`), on its own ports
   (`T3CODE_DEV_INSTANCE=p3code-dev`, 15231/7191) so it never collides with the
   production server on 3773 or other worktrees' dev runners.

What reloads how:

| Edit in the live worktree                       | Effect                                                                                                                                         |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/**` (renderer)                        | Vite HMR — the window updates in place, state kept                                                                                             |
| `apps/server/**`, `packages/**` (server side)   | `vp pack --watch` rewrites `apps/server/dist/bin.mjs`; `dev-electron.mjs` restarts Electron, which respawns the backend (~3 s, window reopens) |
| `apps/desktop/src/**` (Electron main / preload) | `vp pack --watch` rewrites `dist-electron/*.cjs`; Electron restarts (~3 s)                                                                     |
| `pnpm-lock.yaml`, `vite.config.ts`, env files   | relaunch P3 Code Dev                                                                                                                           |

No production build is involved: no `electron-builder`, no DMG, no web `vp
build` (`T3CODE_DESKTOP_LIVE=1` makes the desktop `dev` task skip its `t3#build`
dependency; the server watcher owns `apps/server/dist`).

An agent can check its change landed without touching the user's screen: the
dev Electron exposes the Chrome DevTools Protocol on `127.0.0.1:9333`
(`P3_DEV_REMOTE_DEBUGGING_PORT`, `0` disables) — `GET /json` lists the page,
then `Runtime.evaluate` / `Page.captureScreenshot` over its websocket.

Settings › General › About (P3 Code build) and the palette's **About P3 Code** show the commit the launch started from (`P3 Code dev @ <sha>`).
Logs live in `~/Library/Logs/P3 Code Dev/` (`dev-latest.log`,
`server-watch.log`, `launcher.log`).
`P3_DEV_UPDATE_ONLY=1 "/Applications/P3 Code Dev.app/Contents/MacOS/p3-code-dev"`
fetches, fast-forwards (when clean) and reports without touching a running app.
The dev build is visually distinct everywhere (Dock, About, splash, favicon)
through `assets/dev/blueprint-*`; production icons stay in `assets/prod/`.

Running it alongside the production app is supported and the normal way to use
it. A server holds an exclusive ownership lock on its state directory
(`apps/server/src/serverOwnership.ts`), so Dev never opens production's
`~/.t3/userdata`: each launch snapshots it instead. SQLite databases are copied
with SQLite's online backup API (`sqlite3 .backup`, a consistent snapshot taken
while production keeps writing); everything else is mirrored with `rsync`
(attachments are cloned copy-on-write the first time); logs,
`server-runtime.json` and the ownership lock stay Dev's own. The copy is cleared
of scheduled tasks and their pending webhook deliveries and replay keys, the
effect outbox, launch workflows, command receipts, provider session runtime,
auth sessions and pairing links (the launcher's `SIDE_EFFECT_TABLES`: upstream's
`migrate-dev-db` set plus the webhook tables, which survive here because foreign
keys are off), and `continueThreadsAfterServerUpdate` is forced off in the
copy's `settings.json` (including per-project overrides): otherwise upstream's
restart continuation resumes every run that was live in production at copy time
as a second agent on the same thread and repo. Idle compaction is forced off
there too (`idleCompaction: "off"`), since it sends `/compact` turns on its own. So the dev server never repeats work production
owns. Dev's own
changes last until the next launch replaces the copy, and a schema migration in
the live tree only ever touches the copy. The dev Electron runs as
`P3 Code (Dev)` under its own bundle id, so windows, Dock tiles and ports never
collide.

## Changelog (What's new)

**What's new** (in the command palette's P3 Code menu, ⌘K or ⋯ More on a phone, and in Settings › General › About) opens
`/changelog`, a scrollable feed of every P3 Code release rendered from
[`apps/web/src/components/exowatt/exowattChangelog.ts`](../apps/web/src/components/exowatt/exowattChangelog.ts).

A user-visible `exowatt:` PR still adds one plain-language bullet (what changed for the person using the app) to the top entry, whose `version` is `next`. When the Roadrunner release publishes a build, it automatically finalizes a populated `next` entry with the release version, upstream base, and date, then starts a fresh empty `next` entry before building. The feed hides that empty placeholder; internal-only changes (CI, pipeline) need no bullet.

## Patch stack rules

- Every `exowatt:` change that alters behaviour gets a row in [`docs/internals/exowatt-delta.md`](../docs/internals/exowatt-delta.md) — the rebaser reads it before resolving conflicts.
- One commit per logical change, prefixed `exowatt:`.
- Keep patches additive where possible; anything invasive should be proposed
  upstream instead.
- Never commit directly to upstream files without an `exowatt:` commit — the
  rebase pipeline is the only thing that moves the base.

## PR gates

PRs merge without human review; the authoring agent verifies locally. CI runs on
**Roadrunner** (Exowatt's Woodpecker + Dagger CI, https://cicd.apps.exowatt.com), never on
GitHub Actions. Check builds with `gh rr status|watch|logs|rerun`.

- [`.woodpecker/pr-check.yaml`](../.woodpecker/pr-check.yaml): typecheck and unit/browser
  tests of every distro package (mobile, marketing, the relay and the task cache are never
  checked; [`affected-packages.mjs`](./affected-packages.mjs) lists them), the server and web
  suites sharded, plus the Phi floor. A step whose packages the PR's files never reach skips
  its install and tests (a web-only PR runs no server shard); a root-level change, or a diff
  Woodpecker can't give, runs everything. Job bodies: [`rr-ci.sh`](./rr-ci.sh).
- `ci/woodpecker/pr/pr-check` is the single required status check on `exowatt/main` (repo
  ruleset, admins may bypass). `gh pr merge --auto --squash` merges as soon as it is green;
  `gh pr merge --admin` skips it.
- [`.woodpecker/ci.yaml`](../.woodpecker/ci.yaml): desktop build + built web client boot check,
  the Rust crates, release smoke. Not required. Lint (knip + `vp check`) runs only on a manual
  pipeline until knip is clean.
- DMG check: a manual Roadrunner pipeline on the PR's branch with variable `DMG_CHECK=1`
  ([`.woodpecker/dmg-check.yaml`](../.woodpecker/dmg-check.yaml), same `release.sh`) builds an
  unsigned arm64 DMG on the Roadrunner macOS agent and publishes nothing. Use it for base moves
  and packaging changes; it is not a gate.
- The P3 release and the DMG check run on Roadrunner's macOS agent, or (no agent today) by hand
  on a Mac. The `exowatt-release` GitHub Actions workflow is deleted. The rest of
  `.github/workflows` is upstream's (the manual mobile lint in `ci.yml`, the macOS preview and
  desktop release workflows, `release.yml`), unused by P3. Upstream's `release.yml` remains on
  disk because an upstream test reads it, but is disabled in the Actions UI — leave it disabled
  after every merge from upstream.
- Copilot code review is retired (its org ruleset is disabled). Wingman
  (`exowatt-wingman[bot]`) automatically reviews ready PRs after the newest push
  settles (~5 min); it comments only and does not block merge. CodeQL remains
  an org-level rule, not a repo workflow.

## Secrets

Woodpecker repo secrets (Roadrunner, available to `push` and `manual` events), handed to
`release.sh` by `.woodpecker/release.yaml`:

- `github_release_token` → `GH_TOKEN` (exowatt-woodpecker-bot): fetches `exowatt/main`, lists
  the existing release tags, pushes the release tag, creates the GitHub Release and the
  `pipeline-conflict` issue, and pushes the cask bump to `Exowatt-Labs/homebrew-exowatt`.
- `exowatt_main_deploy_key` → `EXOWATT_MAIN_DEPLOY_KEY`: write deploy key that bypasses the
  `exowatt/main` ruleset, for the finalized changelog commit and a rebased stack.
- `p3_watch_event_secret` → `P3_WATCH_EVENT_SECRET`: sent as the `X-Pipeline-Secret` header on
  the events `release.sh` POSTs straight to p3-watch
  (`https://p3-watch.apps.exowatt.com/api/pipeline-event`, `#p3-code` Slack updates). If unset
  or p3-watch is down, the release is unaffected (notifies never fail the run).
- `exo_macsign_p12_base64`, `exo_macsign_p12_password`, `exo_macsign_asc_key_p8_base64`,
  `exo_macsign_asc_key_id`, `exo_macsign_asc_issuer`, `exo_macsign_team_id` →
  `EXO_MACSIGN_*`: the Developer ID Application `.p12` and its password, the App Store Connect
  API key (`.p8`, key id, issuer) and the team, for [`exo-macsign`](./exo-macsign) (pushed by
  `tools/rr-secrets.sh` in `Exowatt-Labs/exo-macsign`). A release without them fails; by hand
  they come from `~/.config/exowatt-apple-signing`.

[`exo-macsign`](./exo-macsign) is a verbatim copy of `Exowatt-Labs/exo-macsign` (commit
`a663466`); to update it, copy the file from that repo and run its `tests/selftest.sh` first.

## Remote hosts

Upstream installs stock T3 on every SSH remote (a self-contained release
archive since 0.1, `t3@<version>` from npm before), which would leave the
remote without the Phi adapter. P3 instead:

- Ships its own server build as an npm tarball inside the DMG
  (`Contents/Resources/p3-server/t3-<version>.tgz`, also attached to the
  GitHub Release as `P3-Code-server-<relver>.tgz`) and streams it over the
  existing SSH session on first connect
  ([`packages/ssh/src/exowattRemoteServer.ts`](../packages/ssh/src/exowattRemoteServer.ts)).
  Each build lands in its own `~/.t3/p3-server/versions/<version>/` on the
  remote and the launcher's `run-t3.sh` points `T3_NODE_SCRIPT_PATH` at it.
- Requires `phi` on the remote `PATH` (the Phi adapter shells out to it) and
  fails the connection with install guidance if it is missing.
- Requires `node` on the remote (the P3 server is a Node script) and fails
  with install guidance if it is missing, instead of handing over to
  upstream's archive runner.
- Never falls through to upstream's `npx t3@<spec>` bootstrap or release
  archive, in dev builds too. A P3 desktop that cannot find or install a P3
  server fails with guidance rather than starting stock T3 on the remote.

### Compatibility, not equality

The desktop and the remote server are loosely coupled by a compatibility token
`EXOWATT_P3_SERVER_COMPAT` (defined in
[`packages/contracts/src/exowatt.ts`](../packages/contracts/src/exowatt.ts)).
The tarball manifest carries it as `exowattP3Compat`; the connect-time probe
lists every `versions/*` install with its token and the desktop picks:

1. its own bundled version when that is installed;
2. otherwise the newest installed release with the same token — an older or
   newer P3 release, or a dev desktop, all keep using the VM;
3. otherwise, if the desktop bundles a tarball, it installs it (first connect,
   or an incompatible remote) before launching;
4. otherwise it fails with guidance (`P3-NO-COMPATIBLE-REMOTE-SERVER`).

If the remote is compatible but older than the bundled build, the desktop
connects on the installed server immediately and stages the newer build in
the background; a "Remote updated to X" toast confirms and the new server is
used on the next reconnect. Bump the token's revision only when the
desktop/server wire contract changes incompatibly (including an upstream
rebase that changes it; the 0.1.3 base is `p3.5`). Installs from before the token existed
(`0.0.37-exowatt.*`) are treated as `p3.1`.

### Dev builds

A dev desktop (`pnpm dev`) uses the compatible release server already on the
remote. To run the worktree's own server there instead:

```sh
vp run --filter t3 build:bundle   # apps/server/dist
pnpm exowatt:pack-dev-server      # apps/desktop/dev-resources/p3-server/t3-0.0.0-dev.<sha>.tgz
```

then run **Push dev server to this host** from the command palette (or the
connection banner when the remote has nothing compatible). It installs as
`versions/0.0.0-dev.<sha>/` beside the release server and the dev desktop
prefers it; production keeps using the release entry. Upstream's
`T3CODE_DEV_REMOTE_T3_SERVER_ENTRY_PATH` still overrides everything in dev.

### Stock T3 on the remote

P3 refuses to reuse a running **stock** T3 server on the shared `~/.t3`
(upstream's systemd user unit `t3code.service`, or a stray `npx`-launched
`t3 serve`). The connection banner then offers **Stop the stock T3 server on
this host**, which disables the unit and signals stock `t3 serve` processes
over SSH (P3 servers under `~/.t3/p3-server` are never touched, and the stock
runtime stays on disk), then reconnects
([`stopExowattRemoteStockServer`](../packages/ssh/src/exowattRemoteServer.ts)).
The manual equivalent is:

```sh
systemctl --user disable --now t3code.service
pkill -u "$USER" -f '/.bin/t3 serve'
```

Do not run `t3 service install` from a P3 server: upstream's background
service pins and self-updates stock `t3` from npm into `~/.t3/runtime`. The
P3 server build carries an `exowattP3Server` marker in its `package.json`
([`apps/server/src/cloud/exowattP3Server.ts`](../apps/server/src/cloud/exowattP3Server.ts))
and refuses both `t3 service install` and remote self-update with a one-line
reason, so the remote only ever runs a server a P3 desktop installed.
`EXOWATT_P3_SERVER=1|0` overrides the marker for testing; dev builds and the
desktop-bundled local server are unaffected.

Post-release verification (each release, from the installed DMG build):

1. Connect to an SSH remote and open a thread there. Phi should be selectable
   as a provider.
2. On the remote: `ls ~/.t3/p3-server/versions/` shows the release's version
   (after a background upgrade it appears next to the previous one), and
   `grep T3_NODE_SCRIPT_PATH ~/.t3/ssh-launch/*/run-t3.sh` points into that
   directory after a reconnect.
3. On the remote: `systemctl --user is-active t3code.service` reports
   `inactive`, and `~/.t3/runtime/versions/` did not gain a new stock version.
4. Optionally, from the remote server's log, confirm the guard by asking the
   desktop to update the remote server: it must refuse with the
   `P3 Code server` reason instead of downloading `t3@<version>`.

## Why stock auto-update is disabled

Upstream's `electron-updater` feed is never wired in: macOS OTA updates require
a signed app, and we must not let the app replace itself with a stock upstream
build. P3's own updater
([`P3HomebrewUpdateTransport`](../apps/desktop/src/updates/P3HomebrewUpdateTransport.ts))
upgrades the `p3-code` cask from the Homebrew tap behind a one-click restart.
There is no stable/nightly channel selector, upstream's "update every machine"
skips P3 servers (they update from the P3 desktop app), and
`P3CODE_DISABLE_AUTO_UPDATE=1` turns the updater off.
