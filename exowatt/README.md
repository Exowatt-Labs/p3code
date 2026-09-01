# P3 Code (Exowatt T3 Code Distro)

This repo is Exowatt's internal distribution of
[T3 Code](https://github.com/pingdotgg/t3code), branded **P3 Code**.

## How it works

- `exowatt/main` = the latest **upstream stable tag** + a small, ordered patch
  stack (every Exowatt change is its own commit on top of the tag).
- The [`exowatt-release`](../.github/workflows/exowatt-release.yml) workflow
  checks for new upstream stable releases on weekdays (and on manual dispatch):
  1. Rebases the patch stack onto the new tag. Conflicts abort the run and open
     a `pipeline-conflict` issue for the maintainer agent.
  2. Builds an unsigned (ad-hoc signed) arm64 DMG with
     `pnpm dist:desktop:dmg:arm64`.
  3. Publishes a GitHub Release `v<upstream>-exowatt.<run>` with the DMG.
  4. Bumps the cask in `Exowatt-Labs/homebrew-exowatt`.

## Installing

```sh
export HOMEBREW_GITHUB_API_TOKEN=$(gh auth token)
brew tap exowatt-labs/exowatt https://github.com/Exowatt-Labs/homebrew-exowatt.git
brew trust exowatt-labs/exowatt
brew install --cask p3-code
```

Updates: `brew upgrade --cask p3-code`.

## Patch stack rules

- One commit per logical change, prefixed `exowatt:`.
- Keep patches additive where possible; anything invasive should be proposed
  upstream instead.
- Never commit directly to upstream files without an `exowatt:` commit — the
  rebase pipeline is the only thing that moves the base.

## PR gates

PRs merge without human review; the authoring agent verifies locally. CI is
one workflow, [`exowatt-pr-check`](../.github/workflows/exowatt-pr-check.yml):

- Runs on GitHub-hosted `ubuntu-latest` (no Blacksmith, no macOS), target
  under 5 minutes wall clock.
- Typechecks and unit-tests only the packages a PR touches plus their
  dependents ([`affected-packages.mjs`](./affected-packages.mjs)); mobile,
  marketing and the relay are never checked. Docs-only PRs pass in seconds.
- `PR Check` is the single required status check on `exowatt/main` (repo
  ruleset, admins may bypass). `gh pr merge --auto --squash` merges as soon as
  it is green; `gh pr merge --admin` skips it.
- Upstream workflows (CI, previews, mobile, vouch/size, relay deploy) are
  deleted in this fork; deletions rebase cleanly. `release.yml` is kept on disk
  because an upstream test reads it, but is disabled in the Actions UI — leave
  it disabled after every rebase.
- Copilot code review and CodeQL are org-level rules, not repo workflows; they
  do not block merge.

## Secrets

- `TAP_PUSH_TOKEN` (repo secret): token with push access to
  `Exowatt-Labs/homebrew-exowatt`. If unset, the cask bump step is skipped and
  logged as a warning.
- `P3_WATCH_EVENT_SECRET` (repo secret): shared secret authenticating pipeline
  events POSTed to the p3-watch app (`#p3-code` Slack updates). The release
  workflow dispatches `p3-notify.yml` (self-hosted runner, inside the network)
  with the plain `GITHUB_TOKEN`; the relay adds this secret as the
  `X-Pipeline-Secret` header. If unset, the relay fails and the pipeline is
  unaffected (all notify dispatches are `|| true`).

## Why auto-update is disabled

In-app auto-update is patched off (`exowatt: disable in-app auto-update`):
macOS OTA updates require a signed app, and we must not let the app replace
itself with a stock upstream build. All updates ship through the Homebrew tap.

<!-- gate timing probe -->
