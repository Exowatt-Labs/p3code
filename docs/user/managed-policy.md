# Managed policy

A managed policy lets an administrator set defaults, lock settings, and restrict capabilities (such as maximum permission mode, allowed providers, or remote access) for every user on a machine. The T3 Code server enforces the policy for all connected clients (desktop, web, and mobile).

## Roll out a policy

1. Author a JSON policy (see [Write a policy](#write-a-policy)). Do **not** include secrets—all local users can read the policy.
2. Validate it: `t3 policy check policy.json`.
3. Deploy via MDM/GPO or a file to [one supported location](#where-the-policy-goes).
4. Restart T3 Code on the machine (policies load at startup only).
5. Verify with `t3 policy show`.

## Write a policy

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "supportUrl": "https://it.example.com/t3",
  "settings": {
    "defaultRuntimeMode": { "value": "approval-required", "locked": false },
    "enableAgentBrowserAccess": { "value": false, "locked": true }
  },
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop", "local-browser"],
    "telemetry": false
  }
}
```

`schemaVersion` and `organization` are required. Locked controls display your organization name and optional `supportUrl` in Settings.

## Where the policy goes

Use **one** source per machine (having both a native policy and a policy file prevents T3 Code from starting):

| OS          | Native policy                                                                     | Policy file (admin-writable only)                 |
| ----------- | --------------------------------------------------------------------------------- | ------------------------------------------------- |
| **macOS**   | Device configuration profile for `com.t3tools.t3code`                             | `/Library/Application Support/T3Code/policy.json` |
| **Windows** | GPO template or `Policy` (`REG_SZ`) under `HKLM\SOFTWARE\Policies\T3Tools\T3Code` | `C:\Program Files\T3Code\policy.json`             |
| **Linux**   | —                                                                                 | `/etc/t3code/policy.json`                         |

- **macOS profile**: Generate `macos/t3code.mobileconfig` with `t3 policy templates <dir> --policy policy.json` (or `plutil -convert xml1 -o com.t3tools.t3code.plist policy.json`). Deploy as a single device profile (profiles cannot represent `null`; use a policy file if needed).
- **Windows GPO**: Generate `windows/t3code.admx` and `windows/en-US/t3code.adml` with `t3 policy templates <dir>`, import into `PolicyDefinitions`/Intune under **Computer Configuration → Administrative Templates → T3 Code**, set **Organization**, run `gpupdate /target:computer /force`, and restart T3 Code.
- **Windows registry**: Set `Policy` (`REG_SZ`) to single-line JSON (do not mix with GPO template values).

## Sign in with your organization

Give `organization` as an object with a `connectUrl`, and the welcome screen and Settings ›
Sharing & access show **Sign in with <name>**:

```json
{
  "schemaVersion": 1,
  "organization": { "name": "Example Corp", "connectUrl": "https://connect.example.com" }
}
```

`connectUrl` must be `https` (or `http` on `localhost`/`127.0.0.1`, for testing). A build can
also name a sign-in server of its own, used when no policy sets `connectUrl`: P3 Code signs in to
Exowatt's P3 Cloud. To turn sign-in off, set `"connectUrl": ""`. Without a server, nothing below
happens. The button stays hidden and T3 Code reads, writes and fetches nothing for it.

Signing in uses a device code. T3 Code opens `verify_url` in the browser, the person approves the
code there, and T3 Code then asks the server for this computer's setup and applies it:

- **A model key for Phi.** On macOS, T3 Code keeps the key in the login keychain, and `auth.json`
  in Phi's agent folder points at it with
  `!security find-generic-password -s 'P3 Code organization sign-in' -a '<provider>' -w`.
  Elsewhere, the key goes into `auth.json` itself, the same as Phi's own `/login` (owner-only
  file). If `auth.json` already holds a credential for that provider that sign-in did not write,
  such as the person's own key, it stays and Phi keeps using it; T3 Code keeps its key in the
  keychain (or its own secret store) and logs that it kept the existing one. A key sign-in wrote
  itself is refreshed or replaced as the server sends new ones.
- **Phi's gateway models.** When the server lists `gateway.models` and Phi's `models.json`
  lacks them, T3 Code adds the provider (`baseUrl` from `gateway.base_url`, `openai-completions`)
  or appends the missing model ids and updates its `baseUrl`. It never removes a model, skips
  ids a hub model bundle already defines, and backs `models.json` up before its first change.
- **Other credentials**, such as a key for Jev. T3 Code keeps each in its own login keychain
  item on macOS (service `P3 Code organization sign-in: <id>`) and in its own owner-only secret
  store elsewhere, and sets it as the credential's `env` variable for the Phi sessions it starts,
  unless that variable is already set. A credential the server stops sending is removed.
- **Hub bundles.** T3 Code installs them with `phi -p "/hub install <owner/slug>"`, and Phi keeps
  them updated. If Phi isn't logged in to a hub yet, T3 Code logs it in with the sign-in token.
- **MCP servers**, added to Phi's MCP config.
- **A default model**, for T3 Code and for Phi (`defaultProvider`/`defaultModel` in Phi's
  `settings.json`), each only if the person hasn't picked one.
- **Phi itself**, installed when it's missing and the build has a Phi installer.

T3 Code checks with the server again at every start and once a day. If the server answers 401,
T3 Code removes the key, the other credentials and its hub login and shows **Sign in again**.
**Sign out** does the same and tells the server to revoke the key.

The server implements four JSON endpoints, all `POST`:

| Path                     | Auth           | Request                                                         | Response                                                                     |
| ------------------------ | -------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `/api/auth/device/start` | none           | `device_name`                                                   | `device_code`, `user_code`, `verify_url`, `interval`, `expires_in`           |
| `/api/auth/device/poll`  | none           | `device_code`                                                   | `status` (`pending`, `approved`, `denied`, `expired`), `token` once approved |
| `/api/connect/bootstrap` | `Bearer token` | `device_id`, `device_name`, `key_sha256`?, `credential_sha256`? | see below                                                                    |
| `/api/connect/signout`   | `Bearer token` | `device_id`                                                     | anything; T3 Code ignores the body                                           |

The bootstrap response is `status` (`ready` or `pending_approval`), `message`,
`person` (`email`, `handle`, `display_name`), `tier`, `hub_url`, `gateway`
(`provider`, `base_url`, `api_key`, `alias`, optional `models`, or `null`), `credentials`
(optional: `id`, `provider`, `env`, `base_url`, `model`, `api_key`, `sha256`), `bundles`
(`owner/slug` refs), `mcp_servers` (`name`, `url`, `auth`), `defaults` (`provider`, `model`:
Phi's provider and model id, such as `exowatt` and `sonnet`) and `refresh_after_seconds`.
`key_sha256` is the SHA-256 of the key this computer holds, and `credential_sha256` maps each
credential `id` to the SHA-256 of the value it holds. When one matches, the server may send
`api_key: null` and T3 Code keeps its value. A credential's `env` must end in `_API_KEY`, `_KEY`
or `_TOKEN`. With `pending_approval`, T3 Code shows **Your access is waiting for approval** and
stores no key. An optional `policy` sets which providers and Phi models T3 Code offers; see
[Organization policy from P3 Cloud](#organization-policy-from-p3-cloud).

### Organization policy from P3 Cloud

While sign-in is on (a server from the policy or the build, and no `"connectUrl": ""`), T3 Code
offers only the providers the organization turns on. Until the server sends a policy (signed out,
not yet synced, or a server too old to send one), that is **Phi only, with every Phi model**. The
bootstrap response's `policy` replaces that default:

```json
"policy": {
  "schema_version": 1,
  "providers": { "allowed": ["phi", "claudeAgent"] },
  "phi_models": { "allowed": ["exowatt/opus", "exowatt/sonnet"] },
  "default_model": "exowatt/sonnet",
  "fingerprint": "sha256:…"
}
```

- `providers.allowed`: provider IDs, as in [Providers](#providers). Phi is always allowed, and IDs
  this version does not know are ignored.
- `phi_models.allowed`: the Phi models (`<provider>/<model>`) T3 Code lists and runs. `null`, a
  missing key or an empty list allows every model. Phi's own `default` model is listed only while
  the model Phi defaults to is an allowed one.
- `default_model`: where a selection of a model the policy leaves out falls back, when it is
  allowed; otherwise the first allowed model. Default model and text-generation settings show
  the fallback, and a thread on such a model runs its next turn on it.
- Every field may be missing or `null`, and keys T3 Code does not know are ignored.

T3 Code stores the policy with the sign-in, so it holds when T3 Code restarts offline, and drops
it on sign-out or when the server answers 401. It applies without a restart: a provider turned
off closes and shows as unavailable with **<Organization> hasn't enabled <Provider> in P3 Code.
Ask a P3 Cloud admin.**, its threads cannot start turns, and it is no longer offered when adding a
provider. A provider turned on starts. P3 Cloud asks T3 Code to check again every hour.

With a machine policy too, the two combine: a provider runs only if both allow it, and a Phi model
is offered only if both allow it. If they share none, the machine policy's list applies.

## Check what the server loaded

Run `t3 policy show` as the user running T3 Code to inspect the installed policy, fingerprint, and whether the running server has loaded it. After any policy change or removal, restart the desktop app or run `t3 service restart`. Removing a policy restores the user's own saved settings.

> Note: T3 Code **refuses to start** if a policy is unreadable, invalid, uses unknown keys from a newer version, or conflicts with another policy source. Always validate with `t3 policy check` and upgrade T3 Code before deploying newer keys.

## Settings

Run `t3 policy settings` to list every manageable path from `settings.json` and its default.

- `"locked": false` sets a default (users can override).
- `"locked": true` enforces the value across Settings and project overrides.

Key constraints:

- Lock `worktreeCleanup` together with `storageCleanup` worktree rules.
- `observability` (OTLP endpoints) cannot be managed by policy.
- Manage `idleCompaction` (not legacy `compactIdleThreads`).
- Lock `providerInstances.<id>` as a whole, or pin per-driver fields under [`limits.providers.instances`](#providers).

## Limits

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop"],
    "connect": false,
    "webhookTasks": false,
    "browserCookieImport": false,
    "previewTunnel": false,
    "worktreeLayoutCommands": false,
    "telemetry": false,
    "providers": {
      "allowedDrivers": ["claudeAgent", "codex"],
      "instances": {
        "claudeAgent": {
          "locked": true,
          "environment": [{ "name": "CLAUDE_CODE_USE_BEDROCK", "value": "1" }]
        }
      }
    },
    "updates": { "mode": "auto", "feedUrl": "https://updates.example.com/t3code/" }
  }
}
```

### Permission modes

`maxRuntimeMode` caps all threads (`approval-required`, `auto-accept-edits`, `auto`, or `full-access`). Threads above the cap cannot run until lowered.

When `maxRuntimeMode` is set, users cannot modify provider launch settings (`binaryPath`, `launchArgs`, config home, or env vars)—pin required values (including absolute `binaryPath`s so user `PATH` entries can't shadow them) in `providers.instances`. Leave `acpRegistry` out of `allowedDrivers` if you don't want users adding arbitrary ACP Registry agents.

### Clients and T3 Connect

`clients` allows any subset of `desktop`, `local-browser`, and `remote` (keep `desktop` on desktop machines).

- Omitting `remote` restricts the server to loopback, revokes paired devices, disables LAN/Tailscale Serve/T3 Connect, and refuses startup if a Tailscale Serve route still forwards to T3 Code (or if a legacy service has LAN enabled—run `t3 up --no-lan`).
- Set `"connect": false` to disable T3 Connect while allowing LAN/Tailscale remote access.

### Other capabilities

- `webhookTasks: false`: Disables scheduled-task and workflow webhooks.
- `browserCookieImport: false`: Disables importing cookies from other browsers.
- `previewTunnel: false`: Disables remote `localhost` tunneling and port forwarding (streams tabs instead).
- `worktreeLayoutCommands: false`: Disables `t3.json` `worktreeLayout` `create`/`remove` commands.
- `linkedEnvironments: false`: Disables [linked environments](remote-access.md), including existing links: T3 Code stops reading, waiting on, or interrupting threads through them and stops checking whether linked machines are reachable. Users can still unlink and revoke access. Policies that lock the older `linkedEnvironmentsEnabled` setting to `false` keep working and mean the same.
- `telemetry: false`: Disables product usage data and relay tracing for the server, desktop app, and server-opened browsers (does not control `app.t3.codes` or mobile).

### Providers

- `providers.allowedDrivers`: Whitelist of driver IDs (`codex`, `claudeAgent`, `cursor` (Grok Build), `opencode`, `antigravity`, `fx`, `kiro`, `pi`, `phi`, `muse`, `acpRegistry`).
- `providers.instances`: Sets or locks (`"locked": true`) fields across all instances of a driver (e.g., Bedrock/gateway env vars, `binaryPath`, `launchArgs`). Locking `codex` (or using `maxRuntimeMode`) disables ChatGPT-managed Codex; locking `opencode` disables external `serverUrl`.

### Updates

- `mode`: `"auto"` or `"off"` (when updates are managed externally).
- `feedUrl`: Custom update mirror matching GitHub Release layout (`latest*.yml` and installers at root; `t3-*` archives and `SHA256SUMS` under `v<version>/`).
- `allowNightly: false`: Disables the nightly channel.

## What a policy does not cover

- **Provider CLIs**: Restrict underlying CLIs with their own managed settings (e.g., Claude Code managed settings).
- **WSL**: Managed Windows desktop disables its WSL environment; a server started manually inside WSL reads `/etc/t3code/policy.json` in that distro.
- **Local admins / port forwarding**: Administrators can modify policies or T3 Code binaries, and users can still port-forward loopback sockets with external tools. Use OS/MDM controls for binary integrity and network isolation.
