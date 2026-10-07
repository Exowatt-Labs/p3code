/**
 * Source for the T3-owned Pi extension that consumes T3's HTTP MCP server.
 *
 * Pi core has no MCP client. This file is TypeScript that Pi itself loads via
 * `--extension`. It is written to a cache path at session open so packaged
 * AppImage builds do not need a sibling .ts file next to the bundled server.
 *
 * Do not import t3code modules from the string body. The Pi process resolves
 * `@earendil-works/pi-coding-agent` and `typebox` from the user's pi install.
 */
export const PI_T3_MCP_EXTENSION_FILENAME = "pi-t3-mcp-extension.ts";

export const T3_MCP_URL_ENV = "T3_MCP_URL";
export const T3_MCP_BEARER_ENV = "T3_MCP_BEARER_TOKEN";
export const T3_PI_RUNTIME_MODE_ENV = "T3_PI_RUNTIME_MODE";

/**
 * Pi tools whose confirmations the bridge raises as file-change approvals.
 * Auto-accept edits skips them; the adapter keys the approval kind off them.
 */
export const PI_FILE_CHANGE_TOOLS = ["edit", "write"] as const;

/**
 * t3-code MCP tools Pi gets in its tool list from the first turn. Every other
 * tool stays registered but inactive until the agent loads it with
 * `mcp__t3-code__find_tools`: eagerly sending all ~130 schemas cost ~50k
 * prompt tokens on every fresh thread and every mid-run model switch. The core
 * set is delegation, `t3_thread_read` (context-handoff notes after a model
 * switch or fork tell the agent to recover history with it), and PR linking,
 * whose "register every PR" rule lives in its description. Launch, worktree,
 * preview and the other thread tools load on demand.
 */
export const PI_T3_EAGER_TOOLS = [
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "task_cancel",
  "t3_thread_read",
  "link_pull_request",
] as const;

export const PI_T3_FIND_TOOLS_NAME = "mcp__t3-code__find_tools";
export const PI_T3_LOADED_TOOL_ENTRY = "t3-code-loaded-tool";

/**
 * Pi's system-prompt addition: the hard rules of the shared
 * `T3_CODE_ORCHESTRATION_INSTRUCTIONS`, compacted. Pi registers every t3-code
 * tool itself, so the harness-discovery and ACP fallback notes do not apply,
 * and per-tool detail (workspaceStrategy shapes, schedule objects) arrives
 * with each tool's description once find_tools loads it. Keep the rules in
 * step with the shared text.
 */
export const PI_T3_ORCHESTRATION_INSTRUCTIONS = `## T3 Code orchestration

The \`t3-code\` MCP server provides app-owned orchestration; its tools are prefixed \`mcp__t3-code__\`. Only core tools are loaded. Before calling any other T3 tool, named here or elsewhere, load it with \`mcp__t3-code__find_tools\` (exact names); its description has the details.

- Delegated tasks/subagents are child work of this thread. Pick provider and model from \`orchestrator_capabilities\` (the composer's live catalog, not a native tool's model list). Use native subagent tools only for same-provider work they support; otherwise use \`delegate_task\`, also for cross-provider or explicitly T3-owned child tasks. Keep each \`taskId\` for \`task_status\`/\`task_cancel\`. The returned \`childThreadId\` is backing storage; never replace delegation with thread creation.
- \`t3_thread_launch\` (one thread) and \`create_threads\` (a batch sharing this checkout) create ordinary top-level conversations. Use them only when the user explicitly asks for separate/new/top-level threads or conversations, never merely for "subagent" or parallel delegated work.
- Choose a new thread's workspace in the \`t3_thread_launch\` call with \`workspaceStrategy\`: a new \`worktree\`, an \`existing_worktree\`, or \`root\`. Omitting it selects root, not your worktree; \`git worktree add\` or \`cd\` in the prompt does not rebind the thread. \`t3_worktree_list\` finds checkouts; \`t3_worktree_handoff\` moves only the calling thread. Launch has no retry key, so check \`t3_thread_list\` before retrying.
- Recurring work is \`schedule_task\`; the shared app browser is the \`preview_*\` tools (start with \`preview_status\`, \`preview_open\`, \`preview_navigate\`, \`preview_snapshot\`).
- Link other P3 threads as \`[title](p3://thread/<threadId>)\`, never a bare ID: percent-encode the exact ID (including \`thread:project:…\` and \`delegated-task\` IDs) as one path segment, \`)\` included, and escape backslashes and square brackets in the title. Register every pull request you open with \`link_pull_request\` and link PRs by full GitHub URL, never a bare number.
- Keep waits and polling bounded, do not duplicate active work, and reuse stable \`clientRequestId\` values on retries.`;

export const PI_T3_MCP_EXTENSION_SOURCE = `\
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const URL_ENV = ${JSON.stringify(T3_MCP_URL_ENV)};
const TOKEN_ENV = ${JSON.stringify(T3_MCP_BEARER_ENV)};
const RUNTIME_MODE_ENV = ${JSON.stringify(T3_PI_RUNTIME_MODE_ENV)};
const ORCHESTRATION_INSTRUCTIONS = ${JSON.stringify(PI_T3_ORCHESTRATION_INSTRUCTIONS)};
const PROTOCOL = "2025-06-18";
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);
const FILE_CHANGE_TOOLS = new Set(${JSON.stringify(PI_FILE_CHANGE_TOOLS)});
const EAGER_TOOLS = new Set(${JSON.stringify(PI_T3_EAGER_TOOLS)});
const TOOL_PREFIX = "mcp__t3-code__";
const FIND_TOOLS_NAME = ${JSON.stringify(PI_T3_FIND_TOOLS_NAME)};
const LOADED_TOOL_ENTRY = ${JSON.stringify(PI_T3_LOADED_TOOL_ENTRY)};
const FIND_DEFAULT_LIMIT = 5;
const FIND_MAX_LIMIT = 25;

type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

type JsonRpcResponse = {
  readonly id?: number | string;
  readonly result?: unknown;
  readonly error?: { readonly message?: string };
};

type McpTool = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
};

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

function runtimeMode(): RuntimeMode {
  const value = env(RUNTIME_MODE_ENV);
  return value === "approval-required" ||
    value === "auto-accept-edits" ||
    value === "auto" ||
    value === "full-access"
    ? value
    : "full-access";
}

// One short line per tool in the system prompt; the full description
// already travels with the tool definition.
function promptSnippetFor(description: string): string {
  const line = description.split("\\n")[0] ?? description;
  const first = line.match(/^.*?[.!?](?=\\s|$)/)?.[0] ?? line;
  const sentence = first.length >= 40 ? first : line;
  return sentence.length > 160 ? sentence.slice(0, 157) + "..." : sentence;
}

function bareToolName(name: string): string {
  const trimmed = name.trim();
  return trimmed.startsWith(TOOL_PREFIX) ? trimmed.slice(TOOL_PREFIX.length) : trimmed;
}

// Exact names (bare or prefixed, comma/space separated) load exactly those
// tools; otherwise keywords rank not-yet-loaded tools, name matches above
// description matches, so repeating a query reaches lower-ranked matches.
function findDeferredTools(
  query: string,
  catalog: ReadonlyArray<McpTool>,
  loaded: ReadonlySet<string>,
  limit: number,
): McpTool[] {
  const byName = new Map(catalog.map((tool) => [tool.name.toLowerCase(), tool]));
  const words = query.split(/[\\s,]+/).filter(Boolean).map((word) => bareToolName(word).toLowerCase());
  if (words.length > 0 && words.every((word) => byName.has(word))) {
    return [...new Set(words)].map((word) => byName.get(word)!);
  }
  const terms = [...new Set(query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean))];
  const scored: Array<{ tool: McpTool; score: number }> = [];
  for (const tool of catalog) {
    if (loaded.has(tool.name)) continue;
    const name = tool.name.toLowerCase();
    const text = (tool.description ?? "").toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (name.includes(term)) score += 3;
      else if (text.includes(term)) score += 1;
    }
    if (score > 0) scored.push({ tool, score });
  }
  scored.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
  return scored.slice(0, limit).map((entry) => entry.tool);
}

function toolInputSummary(input: unknown): string {
  try {
    return JSON.stringify(input, null, 2).slice(0, 4_000);
  } catch {
    return String(input).slice(0, 4_000);
  }
}

function parseSseOrJson(body: string, contentType: string): JsonRpcResponse {
  if (contentType.includes("text/event-stream")) {
    for (const line of body.split("\\n")) {
      const trimmed = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (trimmed.length === 0) continue;
      const parsed = JSON.parse(trimmed) as JsonRpcResponse;
      if (parsed.id !== undefined || parsed.result !== undefined || parsed.error !== undefined) {
        return parsed;
      }
    }
    throw new Error("MCP SSE response had no JSON-RPC payload.");
  }
  return JSON.parse(body) as JsonRpcResponse;
}

function jsonSchemaToTypebox(schema: Record<string, unknown> | undefined) {
  const unsafe = (Type as { Unsafe?: (value: unknown) => unknown }).Unsafe;
  if (typeof unsafe === "function" && schema !== undefined) {
    return unsafe(schema);
  }
  return Type.Object({}, { additionalProperties: true });
}

function formatMcpContent(result: unknown): string {
  if (result === null || result === undefined) return "";
  if (typeof result !== "object") return String(result);
  const record = result as {
    readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
    readonly structuredContent?: unknown;
    readonly isError?: boolean;
  };
  const texts: string[] = [];
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (part?.type === "text" && typeof part.text === "string") texts.push(part.text);
    }
  }
  if (record.structuredContent !== undefined) {
    texts.push(JSON.stringify(record.structuredContent));
  }
  if (texts.length > 0) return texts.join("\\n");
  return JSON.stringify(result);
}

function isMcpToolError(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "isError" in result &&
    result.isError === true
  );
}

function createMcpClient(endpoint: string, token: string) {
  let nextId = 1;
  let sessionId: string | undefined;

  const headers = (): Record<string, string> => {
    const next: Record<string, string> = {
      accept: "application/json, text/event-stream",
      authorization: token.startsWith("Bearer ") ? token : \`Bearer \${token}\`,
      "content-type": "application/json",
      // Effect's HTTP MCP rejects post-initialize requests without this
      // (400). The worktree client in McpHttpServer tests sends the same
      // header; initialize itself does not require it.
      "mcp-protocol-version": PROTOCOL,
    };
    if (sessionId !== undefined) next["mcp-session-id"] = sessionId;
    return next;
  };

  const request = async (method: string, params?: unknown, signal?: AbortSignal) => {
    const id = nextId++;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal,
    });
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    const body = await response.text();
    if (!response.ok) {
      throw new Error(\`MCP \${method} failed (\${response.status}): \${body.slice(0, 400)}\`);
    }
    if (body.length === 0) return undefined;
    const parsed = parseSseOrJson(body, response.headers.get("content-type") ?? "");
    if (parsed.error) {
      throw new Error(parsed.error.message ?? \`MCP \${method} returned an error\`);
    }
    return parsed.result;
  };

  const notify = async (method: string, params?: unknown, signal?: AbortSignal) => {
    await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      signal,
    });
  };

  return {
    async connect(signal?: AbortSignal) {
      await request(
        "initialize",
        {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: "t3-pi-mcp", version: "1.0.0" },
        },
        signal,
      );
      await notify("notifications/initialized", {}, signal).catch(() => undefined);
    },
    async listTools(signal?: AbortSignal) {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      do {
        const result = (await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          signal,
        )) as { tools?: McpTool[]; nextCursor?: string } | undefined;
        tools.push(...(result?.tools ?? []));
        cursor = result?.nextCursor;
      } while (cursor);
      return tools;
    },
    async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
      return request("tools/call", { name, arguments: args }, signal);
    },
  };
}

export default async function t3McpExtension(pi: ExtensionAPI) {
  // Workaround for an upstream Pi context-budgeting bug: pi-ai reuses the
  // previous response's usage even when a fork's instructions/tools differ,
  // then reserves almost all remaining context for output. OpenRouter can
  // reject even a short conversation. Remove this cap when Pi accounts for
  // the current request prefix reliably (api/simple-options + utils/estimate).
  pi.on("before_provider_request", (event, ctx) => {
    if (ctx.model?.provider !== "openrouter") return;
    const payload = event.payload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return;
    const replacement = { ...payload } as Record<string, unknown>;
    let changed = false;
    for (const key of ["max_tokens", "max_completion_tokens"]) {
      const limit = replacement[key];
      if (typeof limit === "number" && Number.isFinite(limit) && limit > 32_768) {
        replacement[key] = 32_768;
        changed = true;
      }
    }
    if (changed) return replacement;
  });

  // Pi deliberately leaves permission policy to extensions. T3's injected
  // bridge uses Pi's public blocking tool hook so the shared runtime modes
  // keep their normal meaning without replacing or shadowing Pi's runtime.
  pi.on("tool_call", async (event, ctx) => {
    const mode = runtimeMode();
    if (mode === "full-access" || READ_ONLY_TOOLS.has(event.toolName)) return;
    if (mode === "auto-accept-edits" && FILE_CHANGE_TOOLS.has(event.toolName)) {
      return;
    }
    const approved = await ctx.ui.confirm(
      \`Allow \${event.toolName}?\`,
      toolInputSummary(event.input),
    );
    if (!approved) {
      return { block: true, reason: \`\${event.toolName} was declined in T3 Code.\` };
    }
  });

  const endpoint = env(URL_ENV);
  const token = env(TOKEN_ENV);
  if (endpoint === undefined || token === undefined) {
    pi.on("session_start", async (_event, ctx) => {
      ctx.ui.notify(
        "t3-code MCP unavailable: T3_MCP_URL or T3_MCP_BEARER_TOKEN is missing.",
        "warning",
      );
    });
    return;
  }

  const client = createMcpClient(endpoint, token);
  let started: Promise<void> | undefined;
  const registered = new Set<string>();
  const deferred: McpTool[] = [];
  const loaded = new Set<string>();

  // Withhold deferred tools that this session has not loaded. Pi rebuilds the
  // system prompt and tool list from the active set only, so inactive tools
  // cost nothing until find_tools activates them.
  const applyToolModes = () => {
    if (registered.size === 0) return;
    const withheld = new Set(
      deferred.filter((tool) => !loaded.has(tool.name)).map((tool) => TOOL_PREFIX + tool.name),
    );
    const active = pi.getActiveTools();
    const next = active.filter((name) => !withheld.has(name));
    for (const name of registered) {
      if (!withheld.has(name) && !next.includes(name)) next.push(name);
    }
    if (next.length !== active.length || next.some((name, index) => name !== active[index])) {
      pi.setActiveTools(next);
    }
  };

  // Loaded tools are session state: a resumed or forked session keeps them.
  const restoreLoadedTools = (ctx: { sessionManager?: { getBranch?: () => unknown[] } }) => {
    loaded.clear();
    for (const entry of ctx.sessionManager?.getBranch?.() ?? []) {
      const record = entry as { type?: string; customType?: string; data?: { tool?: unknown } };
      if (record.type !== "custom" || record.customType !== LOADED_TOOL_ENTRY) continue;
      if (typeof record.data?.tool === "string") loaded.add(record.data.tool);
    }
  };

  const registerFinder = () => {
    if (deferred.length === 0 || registered.has(FIND_TOOLS_NAME)) return;
    const names = deferred.map((tool) => tool.name).join(", ");
    registered.add(FIND_TOOLS_NAME);
    pi.registerTool({
      name: FIND_TOOLS_NAME,
      label: "find_tools",
      description: [
        "Load more t3-code MCP tools. Only core t3-code tools are loaded up front; the rest are listed here and become callable after this loads them.",
        \`Not loaded yet: \${names}.\`,
        "Pass exact names (comma-separated) or a few words for the capability you need.",
      ].join(" "),
      promptSnippet: "Load more t3-code MCP tools by name or capability",
      promptGuidelines: [
        \`Only core t3-code tools are loaded up front. To use any other T3 tool named in these instructions or the user's request (for example schedule_task, create_threads, thread_update or settings_update), call \${FIND_TOOLS_NAME} with its name first.\`,
      ],
      parameters: Type.Object({
        query: Type.String({ description: "Exact tool names, comma-separated, or capability keywords." }),
        limit: Type.Optional(
          Type.Integer({
            minimum: 1,
            maximum: FIND_MAX_LIMIT,
            description: \`Maximum keyword matches to load. Default \${FIND_DEFAULT_LIMIT}.\`,
          }),
        ),
      }),
      async execute(_toolCallId, params) {
        const input = (params ?? {}) as { query?: unknown; limit?: unknown };
        const query = typeof input.query === "string" ? input.query : "";
        const limit =
          typeof input.limit === "number" && Number.isFinite(input.limit)
            ? Math.min(FIND_MAX_LIMIT, Math.max(1, Math.floor(input.limit)))
            : FIND_DEFAULT_LIMIT;
        const matches = findDeferredTools(query, deferred, loaded, limit);
        if (matches.length === 0) {
          return {
            content: [{ type: "text", text: \`No t3-code tool matched "\${query}". Not loaded yet: \${names}.\` }],
            details: { server: "t3-code", query, loaded: [] },
          };
        }
        for (const tool of matches) {
          if (loaded.has(tool.name)) continue;
          loaded.add(tool.name);
          try {
            pi.appendEntry(LOADED_TOOL_ENTRY, { tool: tool.name });
          } catch {
            // Persistence is best effort; the tool is still active this run.
          }
        }
        applyToolModes();
        const loadedNames = matches.map((tool) => TOOL_PREFIX + tool.name);
        return {
          content: [
            {
              type: "text",
              text: \`Loaded: \${loadedNames.join(", ")}. Call them directly now.\`,
            },
          ],
          details: { server: "t3-code", query, loaded: loadedNames },
        };
      },
    });
  };

  const ensureStarted = () => {
    if (started !== undefined) return started;
    const attempt = (async () => {
      const signal = AbortSignal.timeout(10_000);
      await client.connect(signal);
      const tools = await client.listTools(signal);
      for (const tool of tools) {
        const name = tool.name;
        const registeredName = TOOL_PREFIX + name;
        if (registered.has(registeredName)) continue;
        const description = tool.description ?? name;
        if (!EAGER_TOOLS.has(name)) deferred.push(tool);
        registered.add(registeredName);
        pi.registerTool({
          name: registeredName,
          label: name,
          description,
          promptSnippet: promptSnippetFor(description),
          parameters: jsonSchemaToTypebox(tool.inputSchema),
          async execute(_toolCallId, params, signal) {
            const result = await client.callTool(
              name,
              (params ?? {}) as Record<string, unknown>,
              signal,
            );
            const text = formatMcpContent(result);
            return {
              content: [{ type: "text", text }],
              details: { server: "t3-code", tool: name },
              ...(isMcpToolError(result) ? { isError: true } : {}),
            };
          },
        });
      }
      registerFinder();
    })();
    started = attempt;
    void attempt.catch(() => {
      if (started === attempt) started = undefined;
    });
    return attempt;
  };

  // Await here so tools exist before session_start and the first prompt.
  // session_start is a retry if the process later reloads the extension.
  // Best effort during extension load. A failed first connection is retried
  // below on session_start instead of pinning this process to the failure.
  await ensureStarted().catch(() => undefined);

  pi.on("session_start", async (_event, ctx) => {
    try {
      await ensureStarted();
      restoreLoadedTools(ctx);
      applyToolModes();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(\`t3-code MCP unavailable: \${message}\`, "warning");
    }
  });

  // Deliver orchestration guidance through pi's real system-prompt channel.
  // Wrapping the first user message instead would stop it from starting
  // with "/" and silently break slash-command expansion.
  pi.on("before_agent_start", (event) => ({
    systemPrompt: event.systemPrompt + "\\n\\n" + ORCHESTRATION_INSTRUCTIONS,
  }));
}
`;
