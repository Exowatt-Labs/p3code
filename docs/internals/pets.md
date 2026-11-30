# P3 pets integration

P3 includes the MIT-licensed T3 Code Pets runtime from
https://github.com/RaymondWKWong/t3code-pets at commit
`7f9eae75256880362f7a53cd1f312a72a245f76b` (framework 1.0.0, Romeo 1.0.0).
The license is preserved under `apps/web/src/components/exowatt-pets/vendor/LICENSE`.

## Update boundary

The runtime is checked in under `apps/web/src/components/exowatt-pets/vendor`,
with upstream core/react tests. Package imports are relative and formatting follows
P3. P3 changes to the vendored implementation: `usePetAnimation` schedules at
100 ms rather than display-refresh requestAnimationFrame frequency; `animation`
maps waiting-for-user to the waving row (Romeo's "waiting" row reads as asleep),
looped without the idle break, and success to the jumping row; `PetHost` takes a
`renderAccessory` prop for the speech bubble, `defaultPetId` (shown while nothing is
selected, so the default follows the theme without being saved), `park` (where an
unmoved pet sits; null hides it) and `onActivate` (P3 opens the thread that needs you).
Without `park` it defaults to bottom-right. Upstream's `PetsSettingsPanel` is not
vendored: P3's settings page uses its own settings rows. Hidden-window and
reduced-motion handling remain upstream behavior. Keep this delta when updating.

`romeo.t3pet` contains upstream's four unmodified files from `pets/romeo`, zipped
with a fixed 2000-01-01 timestamp. `koi.t3pet` is P3's own, drawn by
`node scripts/generate-koi-pet.ts` (deterministic; `--preview <dir>` also writes the
atlases as PNG). Edit the script and rerun it rather than touching the archive. Vite emits the archive with a content hash and
resolves its URL relative to the app, so desktop and remote web clients load it
without localhost addresses or CDN dependencies. Archive validation runs before
installation, with size, manifest, path, file-type, and image-dimension checks.

P3 owns `petRuntime`, `P3PetsHost`, `PetsOverlay`, `P3PetsSettings`, `petSignals`,
and `P3PetBubble`. The host is lazy loaded behind an error boundary. Thread signals
come from `ThreadNotificationCoordinator`, which already watches every environment's
thread shells: while a pet is shown it reports each visible thread's sidebar status
to `petSignals` (needs you > error > working > success > idle; archived, snoozed and
hidden threads never count) and turns its needs-you and completion events into
bubbles in place of the in-app toast. With no pet shown the coordinator does no pet
work. Nothing is selected on a fresh device: the Koi theme shows the koi, every other
theme Romeo, and only an explicit choice is saved. `ChatCanvas` reports the chat's text
column through `P3PetLaneReporter`, and an unmoved pet parks in the gutter beside it
(`petPlacement.ts`), clear of an inline details card, or hides when no gutter fits, so
it never covers messages or the composer; then the in-app toast comes back. The
remaining integration points are the root host and Customize route and navigation, plus a redirect for the old Settings URL. No server protocol or provider adapter changes are needed.

These are ordinary files in P3's Exowatt patch stack, included in every build.
Do not run the upstream exact-commit installer or `t3-update` against P3. An upstream
T3 update rebases this patch through the existing distro pipeline. Compile the web
app and run the pets tests after rebasing; a changed thread contract is a type error,
not a silently skipped installation. Pet imports are data, never executable plugins.

## Updating the runtime or bundled pet

1. Fetch a reviewed upstream release/commit and record its SHA here.
2. Replace `vendor/core` and `vendor/react` from upstream `packages/*/src`, retain
   their focused tests and license, and convert core imports to `../core/index.js`.
3. Reapply the animation scheduling delta and P3 formatting. Keep host integration
   outside `vendor` so upstream runtime updates do not overwrite it.
4. Rebuild the bundled archive if Romeo changed; update exact dependency versions
   in the web package and regenerate the lockfile if required.
5. From `apps/web`, run `../../node_modules/.bin/vp test run --project unit
   src/components/exowatt-pets src/components/settings/settingsSearch.test.ts`,
   `../../node_modules/.bin/tsgo --noEmit`, and the production web build.

The existing web CI automatically includes these tests and sources. The bundle
lifecycle test validates the actual shipped archive and reopens the same database
without losing disabled state, size, or position. Upstream store tests verify
version upgrades and refusal to replace newer pets with older bundles.

Keep the IndexedDB name `t3code-pets` and its versioned migration contract stable.
Bundled initialization preserves user preferences and newer installed pet versions;
never reset the database as an update strategy. No pet state goes into the P3 server
or shared live SQLite database. Native mobile rendering is out of scope.
