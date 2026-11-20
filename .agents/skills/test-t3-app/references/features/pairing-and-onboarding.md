# Pairing and onboarding

Getting a browser into an environment (pairing, agent sign-in, guest links), the first-run setup wizard, and the empty states before a project or thread exists.

## What exists

- pair: `/pair` "Pair with this environment"; a token in the URL auto-submits and is stripped; otherwise paste into "Pairing token", then "Continue" ("Pairing..." while busy) or "Reload app" (`PairingRouteSurface.tsx`).
- hosted-pair: on the hosted static app, a `/pair` link with backend host + token shows "Pairing backend" → "Backend paired" + "Open app", or "Pairing failed" + "Try again".
- first-run-gate: on `/` with a fresh workspace and no `onboardingCompletedAt`, the app redirects to `/welcome`; stalls show "Still connecting" + "Reload", or "Could not read settings" + "Retry" (`FirstRunGate.tsx`).
- welcome: "Welcome to P3 Code" with org sign-in card (primary only), "Agents", "Projects" (import scan), optional "Phone" section; footer "Start without an agent" and "Start" / "Import N projects and start" / "Import threads and start" (`WelcomePage.tsx`).
- home: `/` opens a new draft thread in the most recent project; only with zero projects does it show `NoProjectsHero` "What should we work on?" with "Add project" (opens the palette's add-project view) and "Start without a project" when a scratch environment exists.
- no-active-thread: a thread route whose thread is missing shows "No active thread" + "Pick a thread to continue" (`NoActiveThreadState`).
- connect-agent: `/connect-agent?…` "Agent sign-in" page: "Connect <client>", access level radio ("Read only" + runtime modes), "Approve <level>" / "Deny".
- approve-agent: `/approve-agent?environment=…`, hosted static app with cloud config only (else redirects to `/`): "Sign in to approve".
- connect: `/connect` CLI authorize page, only when `connectCliAuthRoutesEnabled()`; otherwise redirects to `/`.
- guest: `/guest?share=…` read-and-message view for a "Share with guest" link; bad/ended links show "This link has ended or is not valid".

## How a user reaches it

Dev: the pairing URL printed by `vp run dev`; fresh token via `node apps/server/src/bin.ts pair`. Unpaired visits land on `/pair`; paired visits to `/pair` redirect to `/`. `/welcome` requires auth (else → `/pair`). Add a project from the hero, the sidebar "Add project" icon, or the palette (see [command-palette.md](command-palette.md)).

## Drive it with the Browser panel

- Pair: `preview_navigate` to the full pairing URL once, then `preview_wait_for` URL `/` and assert the sidebar loads. Error path: navigate to `/pair`, `preview_act` type a junk value into textbox "Pairing token", click "Continue", assert an error alert; the token field stays filled.
- Welcome: `preview_navigate` `/welcome` directly (it opens even after setup is done). `preview_snapshot`, assert headings "Agents" and "Projects"; agent rows expose buttons "Set up: <name>" / "Turn on: <name>". Cancel path: "Start without an agent" lands on `/` (or a new thread when a project was imported).
- Persistence: after finishing, reload `/`; it must NOT bounce back to `/welcome`.
- Empty states: with no projects, assert "What should we work on?"; click "Add project" and assert `[data-command-palette]` opens with path placeholder.
- Connect-agent: needs a real authorization request in the query; with none, assert "This sign-in cannot continue".

## Gotchas

- The pairing token is one-time: navigating the same URL twice fails. Get a fresh one rather than retrying.
- Successful pairing does a full `window.location.reload()`; earlier snapshot refs are dead.
- First-run decision waits up to 4s for evidence; snapshot too early and you see a blank page, not a bug.
- Welcome "Agents" setup can open terminals and install CLIs, and "Phone"/T3 Connect need cloud sign-in: do not complete them in tests.
- Importing projects writes real projects/threads into `.t3`; archive them afterwards or reset the state.
- `approve-agent`, hosted pairing and `/connect` are hosted/cloud-gated and redirect away in a plain dev server.
