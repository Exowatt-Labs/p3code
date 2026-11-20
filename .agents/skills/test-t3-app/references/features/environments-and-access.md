# Environments and access

Which machines this client connects to (Environments), who may reach a machine (Sharing & access), secret providers, and how remote machines show up in chat.

## What exists

- environments: `/settings/connections`, section "Environments" with "Add environment", one row per saved environment (status subtitle, "Routes", "Permissions", "Switch on/off <label>" switch, "More actions for <label>" menu); empty state "No saved remote environments" (`ConnectionsSettings`, `SavedEnvironmentRows`).
- add-environment: dialog "Add Environment": "Remote link" (Host + Pairing code; pasting a full pairing URL fills both) and, desktop only, "SSH" (host/alias autocomplete, Username, Port).
- diagnosis: failing rows show a diagnosis summary; panel has "What to try", "Retry now", "Copy diagnostics", "Add direct route" (`ConnectionDiagnosisDetails`).
- routes: "Add a route to <label>" re-pairs the same machine over another address; "Add T3 Connect" fallback when offered.
- linked-environments: "Linked environments" section ("Link" → dialog "Link an environment", rows with "Forget"); only for hosts that support peer links (`LinkedEnvironmentsSettings`).
- this-app (desktop): "This app" section, "Remote health-check timeout" select.
- access: `/settings/access` ("Sharing & access"): machine section (Version, network access/Tailscale HTTPS/WSL rows on desktop, T3 Connect row, "Permissions" details), "Authorized clients", "T3 Connect devices" (Approve/Deny/Revoke), agent tools + feads on the primary env.
- authorized-clients: "Create link" → dialog "Create pairing link" (Client label, Permissions, "Create link"); pairing-link rows with "Share" (QR + endpoint picker), "Copy code"/"Show link", "Revoke"; client rows with status dot, "This device" badge, "Revoke"; header "Revoke others", "Use in another app (MCP)".
- secrets: `/settings/secrets`, "Add provider" → "Add a 1Password provider"; rows with Edit/Remove; only when `T3CODE_FEATURE_SECRETS` is `1`/`true`, else redirects to `/settings/general`.
- chat-ui: composer "Run on" select (`BranchToolbarEnvironmentSelector`, items per machine, "Auto balance", "Add to another machine"), dialog "Add to another machine" (clone over SSH/HTTPS, copy ignored files), machine chips "Machine, <label>" (`EnvironmentContextChip`), status dots (`ConnectionStatusDot`, aria-label = tooltip text).
- ssh-prompt (desktop only): dialog "SSH verification required" with countdown, "Cancel"/"Continue".

## How a user reaches it

- Settings nav group "Connections": "Environments", "Sharing & access", "Secrets" (gated). `mod+,` opens settings.
- `/settings/access?machine=<environmentId>` opens access for that machine; with >1 candidate a "Showing access for" select (aria-label "Environment") appears.
- Composer: "Run on" control, shortcut `mod+shift+h` (`composer.host`); only shown when there are several machines or add targets.

## Drive it with the Browser panel

- `/settings/connections`: `preview_snapshot`, assert "Environments" section and either rows or "No saved remote environments".
- Add flow cancel path: click "Add environment", assert dialog "Add Environment", press Escape, assert nothing added.
- Add flow success: needs a second dev server's pairing URL (`node apps/server/src/bin.ts pair` against that server). Paste it into Host, click "Add environment", wait for toast "Environment connected"/"Backend added" and the row's subtitle "Connected".
- Error path: bad host/code shows inline error in the dialog plus toast "Could not add backend".
- Toggle "Switch off <label>": row dims, status tooltip "Switched off"; switch back on and wait for "Connected".
- Access: on `/settings/access` open "Create link" → type label → "Create link"; assert new row; "Share" toggles the QR panel ("Reach this machine via" endpoint picker); "Revoke" the link you made.
- Chat: open a thread, assert `[aria-label="Run on"]` shows the active machine; open it and read items, Escape without changing a started thread.
- Persistence: reload settings pages and assert rows/links survive, and removed items stay gone.

## Gotchas

- Remote environments need a second running P3/T3 server or a Tailscale peer; skip with reason when none.
- Never revoke the client you test through: its row has "This device" and no Revoke. "Revoke others" runs WITHOUT a confirm unless T3 Connect devices are involved; avoid it.
- Removing an environment ("Remove from this device…") forgets pairing, credentials and cached threads; confirm text says so. Remove only environments you added; prefer "Switch off" for existing ones.
- Network access, Tailscale HTTPS and WSL toggles restart the backend ("Restart and enable/disable"); do not flip them in tests.
- T3 Connect rows, cloud lists and the MCP wizard need cloud public config (`hasCloudPublicConfig`); absent in most dev builds.
- SSH mode, health-check timeout, "This app", network/WSL rows and the SSH prompt are Electron only (`window.desktopBridge`).
- Statuses are live and change under you; re-snapshot after `preview_wait_for` instead of trusting an earlier tree.
- Clean up: revoke pairing links you created, forget links you made, remove test environments, delete test secret providers.
