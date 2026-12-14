# Release Runbook

## Exowatt P3 releases

Every P3 release runs [`exowatt/release.sh`](../../exowatt/release.sh) on a Mac: Roadrunner (Exowatt's Woodpecker + Dagger CI, <https://cicd.apps.exowatt.com>) runs it from [`.woodpecker/release.yaml`](../../.woodpecker/release.yaml) on its macOS agent (`rr-macos-1`, the office Mac mini, since 2026-12-02), selected by label only (`platform: darwin/arm64`, `tier: macos`); if that agent is down, run it by hand on a Mac (below). Every release is Developer ID signed, notarized and stapled, app and DMG, by [`exowatt/exo-macsign`](../../exowatt/exo-macsign) (vendored from `Exowatt-Labs/exo-macsign`): it signs with rcodesign and the Developer ID `.p12` file and never reads or writes a keychain. Its credentials come from `EXO_MACSIGN_P12_BASE64`, `EXO_MACSIGN_P12_PASSWORD`, `EXO_MACSIGN_ASC_KEY_P8_BASE64`, `EXO_MACSIGN_ASC_KEY_ID`, `EXO_MACSIGN_ASC_ISSUER` and `EXO_MACSIGN_TEAM_ID` (the `exo_macsign_*` Woodpecker repo secrets) or, by hand, from the files in `~/.config/exowatt-apple-signing` (mode 0700; `exowatt/exo-macsign doctor` checks them). `release.sh` refuses to release without them and fails on any signing, notarization or stapling error. The build sets `mac.identity: null`, so electron-builder signs nothing itself, and its afterSign hook [`scripts/exowatt-mac-after-sign.ts`](../../scripts/exowatt-mac-after-sign.ts) signs the app with the hardened runtime (main executable: [`apps/desktop/resources/entitlements.mac.plist`](../../apps/desktop/resources/entitlements.mac.plist); the Electron helpers: `entitlements.mac.{helper,renderer,gpu,plugin}.plist`; every other Mach-O, such as the Phonon helper, no entitlements) and verifies the signatures. After the build, `release.sh` notarizes the app and staples its ticket inside the DMG (the DMG is reopened writable and written back in its own format), then signs, notarizes and staples the DMG and checks the app inside it. Notarization never runs inside the build, so with `RELEASE_BUILD_LOCK=<lock file>` (a Mac shared with other builds) the install and the build wait for that lock with `lockf` and release it before Apple's wait. Upstream's passkey signing still works: with `T3CODE_MACOS_PROVISIONING_PROFILE` set, the main executable takes the rendered passkey entitlements and the profile is embedded. The cask has no quarantine-stripping postflight. The pipeline publishes an arm64 DMG (`P3-Code-<version>-arm64.dmg`, the asset the cask downloads) and the P3 server tarball (`P3-Code-server-<version>.tgz` plus its `.sha256`) as a GitHub Release, updates `Casks/p3-code.rb` in `Exowatt-Labs/homebrew-exowatt`, and reports `build_started`, `release_published`, `build_failed` and `rebase_conflict` straight to p3-watch (`#p3-code`). A push to `exowatt/main` automatically builds the pushed HEAD, without rebasing it (the push trigger was off from 2026-11-12, when Roadrunner had no macOS agent, until 2026-12-02). Documentation-only and CI-only pushes (`docs/**`, `**/*.md`, `.github/**`, the check pipelines) are ignored, as are the release bot's own `exowatt: changelog: finalize …` commits and any commit carrying `[skip release]`. The script derives its base version from the newest upstream stable or nightly tag in HEAD's ancestry (the fork does not mirror upstream tags): an upstream `v0.1.1-nightly.*` produces `0.1.1-exowatt.<N>` rather than falling back to the latest stable `0.1.0`. `N` is one above the highest `v*-exowatt.N` tag already on the repo (any base version), read with `git ls-remote` right before the version is stamped; GitHub Actions numbered by run + 2000 (last `0.1.8-exowatt.2232`) and Roadrunner once by pipeline + 1000 (`0.1.8-exowatt.1013`), so deriving `N` from the tags keeps every new release above both without an offset to maintain. If two releases overlap and pick the same `N`, the second fails at its tag push and reports `build_failed` rather than overwriting the first; rerun it. Upstream `-preview.*` tags are maintainers' test builds, not ancestors of a release line, and are not a valid base: the ancestry lookup ignores them, and the script does not reject one passed as `UPSTREAM_TAG`, so never pass one. If a rebase already published a push's change on a new lineage, the superseded push run skips rather than releasing its obsolete pre-rebase SHA.

There is no automatic upstream rebase: the weekday stable-tag schedule was removed on 2026-10-07, so moving to a new upstream T3 release is a deliberate step. Run the release pipeline by hand on `exowatt/main` (cicd "Run pipeline", or `gh rr`) with variable `RELEASE=1`: alone it builds current `exowatt/main` HEAD as-is with the ancestry-derived version; with `UPSTREAM_TAG=<tag>` it rebases onto that tag first (or, with `FORCE=true`, builds HEAD if it is already based on it). The script may push a finalized changelog commit using the `exowatt_main_deploy_key` deploy key (the bot token cannot bypass the `exowatt/main` ruleset); its `[skip release]` marker prevents a second push-triggered release. For push builds this push happens after the release and cask update: if a newer merge prevents a fast-forward, the release still succeeds and logs a warning to reconcile pending changelog notes (which could otherwise appear again in the next release). The cask is pushed with the same `github_release_token` bot token that publishes the release; a failed cask push fails the run, so treat a red run as incomplete until the cask version matches the GitHub Release.

For upstream syncs, follow [Merging upstream](../internals/exowatt-delta.md#merging-upstream).

To build a branch's DMG without publishing anything, run the manual `DMG_CHECK=1` pipeline ([`.woodpecker/dmg-check.yaml`](../../.woodpecker/dmg-check.yaml), unsigned) on it, or `DMG_CHECK=1 bash exowatt/release.sh` by hand (signed and notarized when exo-macsign finds credentials). Check a signed DMG with `exowatt/exo-macsign verify <dmg> --notarized`, or with Apple's tools: `spctl -a -vv -t open --context context:primary-signature <dmg>` (`source=Notarized Developer ID`) and `xcrun stapler validate <dmg>`, and the app inside with `spctl -a -vv <mount>/P3\ Code.app`.

A release by hand, when the Roadrunner macOS agent is down, runs from a fresh clone (a reused tree can publish the previous DMG: `release.sh` takes the first `*.dmg` it finds), with exo-macsign credentials in `~/.config/exowatt-apple-signing` and an admin's GitHub token (it pushes the finalized changelog to `exowatt/main` with that token when `EXOWATT_MAIN_DEPLOY_KEY` is unset):

```sh
git clone https://github.com/Exowatt-Labs/p3code.git p3-release && cd p3-release
git checkout exowatt/main
GH_TOKEN="$(gh auth token)" CI_PIPELINE_EVENT=manual RUN_ID="hand-$(date +%s)" RUN_URL=local \
  RELEASE_BUILD_LOCK=/tmp/exo-sign-build.lock bash exowatt/release.sh
```

After a merge, verify the push-triggered Roadrunner release and the cask version:

```sh
gh rr status            # release pipeline for the merge commit (gh rr logs / watch to follow it)
gh release list --repo Exowatt-Labs/p3code --limit 3
gh api repos/Exowatt-Labs/homebrew-exowatt/contents/Casks/p3-code.rb --jq .content | base64 -d | rg version
```

Beta is the product label, not a release channel or version suffix. Release channels
remain stable and nightly. To ship 0.1.0 Beta, use `channel=stable` and
`version=0.1.0`. Removing the Beta label later is a branding change independent of
the version.

## Upstream T3 releases

Unified release workflow: `.github/workflows/release.yml`. Beta is a product label, not a release channel—channels remain `stable` and `nightly` (plus `preview` for maintainer test builds).

## Channels and triggers

- **Stable (`channel=stable` on `main`, or pushing a `vX.Y.Z` tag):** Manual dispatch promotes the commit from the **highest published nightly version** using its base version unless overridden. Pushing a `vX.Y.Z` tag ships that exact commit. Finalization commits version bumps to `main` using `RELEASE_APP_ID` / `RELEASE_APP_PRIVATE_KEY`.
- **Nightly (scheduled every 30 min when new commits exist and >=6 h elapsed, or manual `channel=nightly` on `main`):** Publishes a GitHub prerelease, `nightly` desktop updater channel, `nightly` npm dist-tag, hosted `nightly` web alias, and marketing site. Does not bump versions on `main`.
  - Pause/resume automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R pingdotgg/t3code` / `gh variable delete PAUSE_NIGHTLY -R pingdotgg/t3code`.
- **Preview (`channel=preview`, any branch—default dispatch channel):** Exercises build, signing, notarization, and smoke tests into a **draft** GitHub release and skips npm, web, AUR, and announcements. **Never publish a preview draft or push a test tag**—there is no dry-run tag path (any non-nightly `v*` tag publishes stable), and published preview tags hide nightlies from the update feed. Rebase onto `main` before dispatching `preview`.
- **PR macOS previews:** Applying the `preview:mac` label triggers a two-workflow split (`desktop-macos-preview.yml` builds the untrusted JS bundle; `desktop-macos-preview-publish.yml` checks author trust against `main`'s `.github/VOUCHED.td`, packages/signs using `main`, and publishes to rolling `desktop-preview`). One-shot per commit; label is removed automatically.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the GitHub Release CLI archive (or `npx t3@<version>`). Keep the release graph order strictly: `release` (CLI archives + `SHA256SUMS` + desktop installers) → `publish_cli` (`t3` npm launcher) → `deploy_web` (hosted channel alias). Never publish clients before the archives and npm launcher exist.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.
- **Hosted web & marketing:** Vercel Git auto-deployments stay disabled (`apps/{web,marketing}/vercel.ts`). Releases build with `--skip-domain` and alias `app.t3.codes` / `latest.app.t3.codes` (stable) or `nightly.app.t3.codes` + marketing (nightly) only after publication.

## Update feed

The desktop updater takes the higher version from GitHub's `releases.atom` and the `update-feed` release's `nightly.json`. It can also scan the GitHub API if Atom has no nightly. **Never delete the `update-feed` release.**

- **Retrying a release.** Once a higher nightly ships, start a fresh run on `main`. Retrying an older run can use an old workflow that predates the rollback check.
- **Pointer failure.** Each nightly and unpaused scheduled run checks `nightly.json` against the highest published nightly version and verifies repairs at the public download URL. Check the download and the GitHub release assets if verification fails. The next scheduled run retries the repair.
- **Atom warning.** Older installs rely on the first nightly among GitHub's ten most recent tags. GitHub can lag just after publication. If the warning persists, inspect the tags in the job log. Only remove confirmed stray tags. Converting a release to a draft leaves its tag in place.
- **To pull a bad nightly:** delete its release and tag, run `gh release delete-asset update-feed nightly.json` (so installs fall back until the next tick rewrites it), and move npm's `nightly` dist-tag back with `npm dist-tag add t3@<last-good> nightly`.

## T3 Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy T3 Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Mobile releases

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.T3CODE_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Nightlies attach the latest internal-testing APK when available.

## Windows payload topology and update validation

Windows packages the bundled server and its unpacked native modules in `resources/server.asar` (+ `server.asar.unpacked`) and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `t3` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `t3` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.t3tools.t3code` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.

## Ongoing stable release checklist

1. Verify the latest nightly (desktop launch, `npm view t3@<version> version`, remote server update + DB migration smoke test).
2. Dispatch **Release** on `main` with `channel=stable` (leave `version` blank unless overriding the nightly's base version).
3. Confirm `Resolve release commit` matches the verified nightly, then verify `release` → `publish_cli` → `deploy_web` all succeed.
4. Smoke-test the published artifacts.
