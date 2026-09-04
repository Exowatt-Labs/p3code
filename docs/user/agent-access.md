# Agent Access (MCP)

Use this when you want a coding agent — Claude Code, a Cursor agent, or a script — to drive P3 Code: open threads, send them messages, read what they said, settle them, and pull the Phi-based summaries. The server exposes this as an MCP endpoint at `<origin>/mcp`, authenticated with an ordinary bearer session you can revoke at any time.

## 1. Find the running server

The desktop app and `t3 serve` both record where they are listening:

```bash
cat ~/.t3/userdata/server-runtime.json
# {"version":1,"pid":…,"port":3773,"origin":"http://127.0.0.1:3773",…}
```

`origin` is what the agent connects to. `t3 agent token` reads this file for you; you only need it by hand for the curl fallback below. A dev server inside a worktree writes the same file under that worktree's data directory (pass `--base-dir` to point the CLI at it).

## 2. Mint a token

In the app, Customize › MCP › **Exowatt connectors** does this for you: **Add to** a harness on the `p3` row mints a token and writes the server entry with its `Authorization` header (Phi, Claude Code, Cursor, OpenCode; Codex and Grok have no place for a header, so add those by hand). The CLI route below is for scripts and for machines without the app.

```bash
npx t3 agent token --label claude-code
```

This issues a 30-day bearer session with the standard client scopes (read and operate threads; no access-management rights) and prints a paste-ready config:

```json
{
  "mcpServers": {
    "p3": {
      "url": "http://127.0.0.1:3773/mcp",
      "headers": { "Authorization": "Bearer eyJ…" }
    }
  }
}
```

Flags:

- `--label <name>`: what shows up in Settings › Authorized Clients (default `coding-agent`).
- `--ttl 7d`: shorter or longer lifetime.
- `--client cursor|claude-code|json`: shape of the printed snippet (default `cursor`; `claude-code` adds `"type": "http"`, `json` is for scripts).
- `--origin http://…`: override the server origin instead of reading `server-runtime.json`.
- `--base-dir <dir>`: target a non-default data directory.

The token is shown once. Treat it like a password: keep it out of git (Cursor's `.cursor/mcp.json` and Claude Code's `.mcp.json` are usually ignored; check your repo's `.gitignore`).

## 3. Connect the agent

**Cursor**: merge the snippet into `.cursor/mcp.json` in the workspace (or `~/.cursor/mcp.json` for every workspace), then reload MCP servers from Cursor Settings › MCP. The server appears as `p3` with the tools below.

**Claude Code**: merge the `--client claude-code` snippet into `.mcp.json` at the repo root, or run:

```bash
claude mcp add --transport http p3 http://127.0.0.1:3773/mcp \
  --header "Authorization: Bearer eyJ…"
```

## 4. What the agent can do

| Tool                | What it does                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `project_list`      | Projects on this server (needed for `thread_create`).                                                                        |
| `thread_list`       | Threads, filtered by state (`needs-you`, `running`, `idle`, `archived`, …) or project.                                       |
| `thread_transcript` | A thread's user/assistant messages, newest first, paginated.                                                                 |
| `thread_summaries`  | The Phi-based digests without an LLM call: subagent/listener results, relay work-log entries, and the latest assistant turn. |
| `thread_create`     | Start a thread in a project with a first message (`text`; model and permission mode optional).                               |
| `thread_forward`    | Send a message (`text`) to an existing thread.                                                                               |
| `thread_respond`    | Answer a pending approval or question.                                                                                       |
| `thread_listen`     | Block until a thread finishes its current turn (or times out).                                                               |
| `thread_supervise`  | Watch a thread for a period and report what happened.                                                                        |
| `thread_update`     | Rename, change model, change permission mode, settle/unsettle, archive/unarchive.                                            |

Typical flow for an agent: `project_list` → `thread_create` → `thread_listen` → `thread_transcript` or `thread_summaries` → `thread_update` with `settled: true` when done.

The list above is exactly what `tools/list` returns to an agent token. The browser-preview tools (`preview_*`) that P3's own in-app agent sessions use need a provider session bound to a browser tab, so they are not listed for environment sessions and cannot be called with one.

## 5. Revoke

```bash
npx t3 auth session list
npx t3 auth session revoke <session-id>
```

or remove the client from Settings › Authorized Clients. Either takes effect immediately for the MCP endpoint.

## 6. curl fallback

The endpoint speaks MCP over streamable HTTP (JSON-RPC 2.0) with server-side sessions: `initialize` once, then echo the returned `mcp-session-id` and the protocol version on every call. Without an MCP client:

```bash
ORIGIN=$(python3 -c 'import json;print(json.load(open("'"$HOME"'/.t3/userdata/server-runtime.json"))["origin"])')
TOKEN=$(npx t3 agent token --label curl --client json | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')

SID=$(curl -sS -i "$ORIGIN/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}' \
  | awk 'tolower($1)=="mcp-session-id:"{print $2}' | tr -d '\r')

mcp() {
  curl -sS "$ORIGIN/mcp" \
    -H "Authorization: Bearer $TOKEN" \
    -H "mcp-session-id: $SID" \
    -H "mcp-protocol-version: 2025-06-18" \
    -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -d "$1"
  echo
}

mcp '{"jsonrpc":"2.0","method":"notifications/initialized"}'
mcp '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
mcp '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"thread_list","arguments":{"state":["needs-you"]}}}'
mcp '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"thread_transcript","arguments":{"threadId":"<thread-id>","turnLimit":5}}}'
```

Tool results are JSON with the typed payload under `result.structuredContent`. An empty `400` means the session or protocol-version header is missing; `401` means the token is missing, expired, or revoked; `403` means the session lacks `orchestration:operate`.

## Troubleshooting

- **`401 Unauthorized` right after minting**: the agent is pointed at a different server than the one whose data directory issued the token. Compare `server-runtime.json` against the `url` in your config.
- **`thread_create` fails with "projectId is required"**: agents connected this way are not themselves threads, so they must name a project. Call `project_list` first.
- **Tools missing after an app update**: reload the MCP server in your agent; the tool list is fetched once at connect time.
- **No `preview_*` tools**: expected. They are only available to P3's in-app agent sessions; see section 4.
