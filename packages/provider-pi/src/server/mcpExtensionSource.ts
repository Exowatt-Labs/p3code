// No T3 imports inside the string; resolve Pi and typebox from the user's Pi install.
import { T3_CODE_BROWSER_TOOL_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@t3tools/provider-core/server/runtimeInstructions";
import { SKILL_TRAILING_PUNCTUATION } from "@t3tools/shared/composerInlineTokens";
import { SCRIPT_PUNCTUATION } from "@t3tools/shared/markdownLinks";

export const PI_T3_MCP_EXTENSION_FILENAME = "pi-t3-mcp-extension.ts";

export const T3_MCP_BROWSER_TOOLS_ENV = "T3_MCP_BROWSER_TOOLS";

export const T3_MCP_URL_ENV = "T3_MCP_URL";
export const T3_MCP_BEARER_ENV = "T3_MCP_BEARER_TOKEN";
export const T3_PI_RUNTIME_MODE_ENV = "T3_PI_RUNTIME_MODE";
export const T3_PI_MCP_EXTENSION_PATH_ENV = "T3_PI_MCP_EXTENSION_PATH";
export const T3_SUBAGENT_ROUTER_ENABLED_ENV = "T3_SUBAGENT_ROUTER_ENABLED";
export const PI_T3_SERVICE_TIER_COMMAND = "t3-service-tier";
export const PI_T3_PREPARED_COMPACTION_COMMAND = "t3-prepared-compaction";
// Pi reports no compaction settings over RPC, so the extension reports its model's compaction
// point as this status whenever a turn starts or the model changes.
export const PI_T3_COMPACTION_POINT_STATUS = "t3-compaction-point";
// Turns that status on; T3 sends it before each turn while background compaction is on.
export const PI_T3_COMPACTION_POINT_COMMAND = "t3-compaction-point";
// Pi's built-in compaction.reserveTokens.
const PI_DEFAULT_COMPACTION_RESERVE_TOKENS = 16_384;
// Anthropic models with fast mode (the \`speed\` field, no beta header); Pi's catalog lists no tiers for them.
export const PI_ANTHROPIC_FAST_MODE_MODELS = [
  "claude-fable-5-2",
  "claude-mythos-5-2",
  "claude-opus-5-5",
] as const;

// These tools trigger file-change approvals, bypassed by Auto-accept edits.
export const PI_FILE_CHANGE_TOOLS = ["edit", "write"] as const;

/**
 * exowatt: core t3-code tools active from the first turn; the rest load via `find_tools`
 * (all ~130 schemas cost ~50k prompt tokens per fresh thread or model switch). Core is
 * delegation, `t3_thread_read` (context-handoff recovery) and PR linking.
 */
export const PI_T3_EAGER_TOOLS = [
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "task_cancel",
  "t3_thread_read",
  "link_pull_request",
] as const;

/**
 * exowatt: Phi's background subagents keep running after their tool call returns, so T3 only saw
 * them at launch, on status reads and at the end. The bridge forwards Phi's live run feed as this
 * widget (never rendered); the adapter reads it so child threads stream like other providers'.
 */
export const PI_T3_PHI_SUBAGENTS_WIDGET = "t3-phi-subagents";
export const PI_T3_PHI_SUBAGENTS_PREFIX = "T3_PHI_SUBAGENTS_JSON:";

export const PI_T3_FIND_TOOLS_NAME = "mcp__t3-code__find_tools";
export const PI_T3_LOADED_TOOL_ENTRY = "t3-code-loaded-tool";

/**
 * exowatt: Pi's compact form of the shared `T3_CODE_ORCHESTRATION_INSTRUCTIONS` (keep the
 * rules in step). Per-tool detail arrives with each tool once `find_tools` loads it.
 */
export const PI_T3_ORCHESTRATION_INSTRUCTIONS = `## T3 Code orchestration

The \`t3-code\` MCP server provides app-owned orchestration; its tools are prefixed \`mcp__t3-code__\`. Only core tools are loaded. Before calling any other T3 tool, named here or elsewhere, load it with \`mcp__t3-code__find_tools\` (exact names); its description has the details.

- Delegated tasks/subagents are child work of this thread. Pick provider and model from \`orchestrator_capabilities\` (the composer's live catalog, not a native tool's model list). Use native subagent tools only for same-provider work they support; otherwise use \`delegate_task\`, also for cross-provider or explicitly T3-owned child tasks. Keep each \`taskId\` for \`task_status\`/\`task_cancel\`. The returned \`childThreadId\` is backing storage; never replace delegation with thread creation. Every delegated review round is a new \`delegate_task\` carrying the brief, prior findings and open objections, with its own \`taskId\` and \`clientRequestId\`; never continue one with \`t3_thread_send\`.
- \`t3_thread_launch\` (one thread) and \`create_threads\` (a batch sharing this checkout) create ordinary top-level conversations. Use them only when the user explicitly asks for separate/new/top-level threads or conversations, never merely for "subagent" or parallel delegated work.
- Choose a new thread's workspace in the \`t3_thread_launch\` call with \`workspaceStrategy\`: a new \`worktree\`, an \`existing_worktree\`, or \`root\`. Omitting it selects root, not your worktree; \`git worktree add\` or \`cd\` in the prompt does not rebind the thread. \`t3_worktree_list\` finds checkouts; \`t3_worktree_handoff\` moves only the calling thread. Launch has no retry key, so check \`t3_thread_list\` before retrying. Asked to settle a thread, this one too: \`t3_thread_organize\`.
- Recurring work is \`schedule_task\`; the shared app browser is the \`preview_*\` tools (start with \`preview_status\`, \`preview_open\`, \`preview_navigate\`, \`preview_snapshot\`). A secret the user must supply (token, API key, webhook signing secret, sudo password) comes from \`request_secret\`: pass its one-time \`secretRef\` to a T3 tool or use \`delivery: "file"\` for a shell command; never ask for, invent or repeat a secret in chat. When a chart, table, diagram or mockup says more than prose, build a self-contained HTML page, check it with \`html_preview\`, then publish it with \`html_render\` before the final reply.
- Another machine: \`t3_environment_links\` lists linked ones; pass its \`environmentId\` to a T3 tool to act there (ids are then that machine's). For a machine the user names that is not linked, call \`t3_environment_link\` with a \`hint\` from their words; never ask for a pairing code in chat.
- Link other P3 threads as \`[title](p3://thread/<threadId>)\`, never a bare ID: percent-encode the exact ID (including \`thread:project:…\` and \`delegated-task\` IDs) as one path segment, \`)\` included, and escape backslashes and square brackets in the title. Register every pull request you open with \`link_pull_request\` and link PRs by full GitHub URL, never a bare number.
- Never poll a running delegate (\`task_status\`, \`sleep\`): follow its \`next\` and end your turn; stop one you no longer need with \`task_cancel\`. Do not duplicate active work, and reuse stable \`clientRequestId\` values on retries.`;

export const PI_T3_MCP_EXTENSION_SOURCE = `\
import { stripFrontmatter, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { Type } from "typebox";

const URL_ENV = ${JSON.stringify(T3_MCP_URL_ENV)};
const TOKEN_ENV = ${JSON.stringify(T3_MCP_BEARER_ENV)};
const RUNTIME_MODE_ENV = ${JSON.stringify(T3_PI_RUNTIME_MODE_ENV)};
const EXTENSION_PATH_ENV = ${JSON.stringify(T3_PI_MCP_EXTENSION_PATH_ENV)};
const BROWSER_TOOLS_ENV = ${JSON.stringify(T3_MCP_BROWSER_TOOLS_ENV)};
const BROWSER_INSTRUCTIONS = ${JSON.stringify(T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim())};
const SUBAGENT_ROUTER_ENABLED_ENV = ${JSON.stringify(T3_SUBAGENT_ROUTER_ENABLED_ENV)};
const DEFAULT_SYSTEM1_ROUTER_URL = "https://router-s1.dev.exowatt.com";
const APPROVED_SYSTEM1_MODEL = "p3-router-s1-r1";
const SYSTEM1_TIMEOUT_MS = 1200;
const SYSTEM1_MIN_CONFIDENCE = 0.55;
const SYSTEM1_MIN_HEAD_CONFIDENCE = 0.45;
const DISALLOWED_VENDOR_PATTERN = /(?:^|[^a-z0-9])(openai|gpt-)/i;
const APPROVED_RARE_CLASS_TAGS = new Set(["stateful_root_cause", "multi_file_linked", "blast_radius_high"]);
const TIER_MODEL_MATCHERS: Record<"cheap" | "balanced" | "strong", ReadonlyArray<string>> = {
  cheap: ["exowatt/qwen4", "qwen4"],
  balanced: ["claude-sonnet-5-5", "claude-sonnet", "sonnet", "gemini-4-neon"],
  strong: ["claude-opus-5-5", "claude-opus", "opus", "claude-fable-5-2", "fable"],
};
const ORCHESTRATION_INSTRUCTIONS = ${JSON.stringify(PI_T3_ORCHESTRATION_INSTRUCTIONS)};
const PULL_REQUEST_LINKING_INSTRUCTIONS = ${JSON.stringify(PULL_REQUEST_LINKING_INSTRUCTIONS)};
const SERVICE_TIER_COMMAND = ${JSON.stringify(PI_T3_SERVICE_TIER_COMMAND)};
const PREPARED_COMPACTION_COMMAND = ${JSON.stringify(PI_T3_PREPARED_COMPACTION_COMMAND)};
const COMPACTION_POINT_STATUS = ${JSON.stringify(PI_T3_COMPACTION_POINT_STATUS)};
const COMPACTION_POINT_COMMAND = ${JSON.stringify(PI_T3_COMPACTION_POINT_COMMAND)};
const DEFAULT_COMPACTION_RESERVE_TOKENS = ${PI_DEFAULT_COMPACTION_RESERVE_TOKENS};
const ANTHROPIC_FAST_MODE_MODELS = new Set(${JSON.stringify(PI_ANTHROPIC_FAST_MODE_MODELS)});
const PI_SKILL_MENTION_PATTERN = new RegExp(${JSON.stringify(String.raw`(?<=(?:^|\s|${SCRIPT_PUNCTUATION.source})[*~]*)\p{Sc}((?:(?!${SCRIPT_PUNCTUATION.source})\S)+)`)}, "gu");
const PI_SKILL_TRAILING_PUNCTUATION = new Set(${JSON.stringify([...SKILL_TRAILING_PUNCTUATION])});
const PI_CURRENCY_NAME_PATTERN = /^[0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?$/;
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

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonRpcResponse = {
  readonly id?: number | string;
  readonly result?: JsonValue;
  readonly error?: { readonly message?: string };
};

type McpTool = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly annotations?: { readonly readOnlyHint?: boolean };
  readonly outputSchema?: Record<string, unknown>;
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

function isInside(root: string, target: string): boolean {
  return target.startsWith(root.endsWith(NodePath.sep) ? root : root + NodePath.sep) &&
    target !== root;
}

// Pi's built-in edit/write normalize these forms before resolving against cwd.
// Leave Windows shell aliases, device paths, and ambiguous names for confirmation.
function resolveEditPath(input: string, cwd: string): string | undefined {
  let path = input.replace(/[\\u00A0\\u2000-\\u200A\\u202F\\u205F\\u3000]/g, " ");
  if (path.startsWith("@")) path = path.slice(1);
  if (path === "~") path = NodeOS.homedir();
  else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\\\"))) {
    path = NodePath.join(NodeOS.homedir(), path.slice(2));
  }
  if (path.startsWith("file://")) path = NodeURL.fileURLToPath(path);
  if (path.length === 0 || path.includes("\\0")) return;
  if (process.platform === "win32") {
    if (path.startsWith("/") || path.startsWith("\\\\") || /^[a-z]:(?![\\\\/])/i.test(path)) return;
    const segments = path.replace(/^[a-z]:/i, "").split(/[\\\\/]/);
    if (segments.some((segment) => segment !== "." && segment !== ".." &&
      (/[. ]$/.test(segment) || /[:<>"|?*]/.test(segment) ||
        /^(con|conin\\$|conout\\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\\.|$)/i.test(segment)))) return;
  }
  return NodePath.resolve(cwd, path);
}

async function isWorkspaceEdit(toolName: string, input: unknown, cwd: string): Promise<boolean> {
  if (typeof input !== "object" || input === null || !("path" in input) ||
    typeof input.path !== "string" || typeof cwd !== "string" || !NodePath.isAbsolute(cwd)) return false;
  try {
    const launchCwd = process.cwd();
    const root = await NodeFSP.realpath(launchCwd);
    if (cwd !== launchCwd && await NodeFSP.realpath(cwd) !== root) return false;
    const target = resolveEditPath(input.path, cwd);
    if (target === undefined || (!isInside(cwd, target) && !isInside(root, target))) return false;
    let candidate = target;
    for (;;) {
      const real = await NodeFSP.realpath(candidate).catch((error: NodeJS.ErrnoException) => {
        if (toolName === "write" && error.code === "ENOENT") return undefined;
        throw error;
      });
      if (real !== undefined) {
        if (candidate === target) {
          if (!isInside(root, real)) return false;
          const file = await NodeFSP.stat(real);
          return file.isFile() && file.nlink === 1;
        }
        return (real === root || isInside(root, real)) && (await NodeFSP.stat(real)).isDirectory();
      }
      // A dangling symlink is an existing entry even though realpath returned ENOENT.
      const exists = await NodeFSP.lstat(candidate).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
      const parent = NodePath.dirname(candidate);
      if (exists || parent === candidate) return false;
      candidate = parent;
    }
  } catch {
    return false;
  }
}

// T3 keys "Always allow this session" on this text, so a cut summary ends with the
// full input's hash: calls that differ only past the cut get separate grants.
function toolInputSummary(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(input, null, 2) ?? String(input);
  } catch {
    text = String(input);
  }
  if (text.length <= 4_000) return text;
  const hash = NodeCrypto.createHash("sha256").update(text, "utf16le").digest("hex");
  return text.slice(0, 4_000) + "\\n... " + (text.length - 4_000) +
    " more characters not shown (sha256 " + hash + ")";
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
    // Zero-argument MCP tools may omit "properties", which some OpenAI-compatible
    // servers reject. Declare it, as Pi does for its own MCP tools.
    return unsafe({
      ...schema,
      type: schema.type ?? "object",
      ...(schema.properties === undefined ? { properties: {} } : {}),
    });
  }
  return Type.Object({}, { additionalProperties: true });
}

type ModelContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function mcpModelContent(result: unknown): ModelContent[] {
  if (result === null || result === undefined) return [];
  if (typeof result !== "object") return [{ type: "text", text: String(result) }];
  const record = result as {
    readonly content?: ReadonlyArray<{
      readonly type?: string;
      readonly text?: string;
      readonly data?: string;
      readonly mimeType?: string;
    }>;
    readonly structuredContent?: unknown;
  };
  const content: ModelContent[] = [];
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        content.push({ type: "text", text: part.text });
      } else if (part?.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
        content.push({ type: "image", data: part.data, mimeType: part.mimeType });
      }
    }
  }
  // Structured output belongs to scripts. Only use it as model text when
  // the server supplied no model-facing blocks, matching Pi's native MCP tools.
  if (content.length === 0) {
    content.push({ type: "text", text: JSON.stringify(record.structuredContent ?? result) });
  }
  return content;
}

function mcpScriptResult(result: JsonValue | undefined) {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result;
  const { _meta: _ignored, ...scriptResult } = result;
  return scriptResult;
}

function mcpOutputSchema(tool: McpTool) {
  return jsonSchemaToTypebox({
    type: "object",
    properties: {
      content: { type: "array", items: { type: "object" } },
      ...(tool.outputSchema === undefined ? {} : { structuredContent: tool.outputSchema }),
      isError: { type: "boolean" },
      _meta: { type: "object" },
    },
    required: ["content"],
  });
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
  // RPC has no trust prompt, so Pi skips an untrusted folder's protected resources. Session
  // replacement reruns this factory without project_trust, and T3 drops notices outside a turn,
  // so check each session's first turn. An explicit --no-approve is deliberate and stays quiet.
  let projectTrustChecked = false;
  pi.on("before_agent_start", (_event, ctx) => {
    if (projectTrustChecked) return;
    projectTrustChecked = true;
    if (ctx.isProjectTrusted() || process.argv.some((arg) => arg === "--no-approve" || arg === "-na")) return;
    ctx.ui.notify(
      \`Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files for \${ctx.cwd} because the folder is not trusted. To load them, run the configured Pi binary there with the same PI_CODING_AGENT_DIR (if set), trust the folder or its parent with /trust, then start a new thread in that same worktree. To trust every project, add --approve to Pi's launch arguments in T3 Code settings; to keep them off without this notice, add --no-approve.\`,
      "warning",
    );
  });

  // Keep skill chips in the request. Pi expands only one leading /skill:
  // command, so use its own frontmatter loader for every selected chip here.
  pi.on("input", async (event, ctx) => {
    if (!/\\p{Sc}/u.test(event.text)) return;
    const commands = pi.getCommands().filter((command) => command.source === "skill");
    const nativeSkill = /^\\/skill:([^ ]+)(?: |$)/.exec(event.text)?.[1];
    const seen = new Set<string>(nativeSkill === undefined ? [] : [nativeSkill]);
    const blocks: string[] = [];
    for (const match of event.text.matchAll(PI_SKILL_MENTION_PATTERN)) {
      // Trim prose punctuation in one pass; a regex boundary here rescans long punctuation runs.
      const token = match[1] ?? "";
      let end = token.length;
      while (end > 0 && PI_SKILL_TRAILING_PUNCTUATION.has(token.charAt(end - 1))) end--;
      const name = token.slice(0, end);
      if (name === "" || seen.has(name) || PI_CURRENCY_NAME_PATTERN.test(name)) continue;
      const command = commands.find((candidate) => candidate.name === "skill:" + name);
      if (command === undefined) continue;
      seen.add(name);
      const path = command.sourceInfo.path;
      try {
        const body = stripFrontmatter(await NodeFSP.readFile(path, "utf8")).trim();
        blocks.push(
          \`<skill name="\${name}" location="\${path}">\\nReferences are relative to \${NodePath.dirname(path)}.\\n\\n\${body}\\n</skill>\`,
        );
      } catch {
        ctx.ui.notify(\`Could not load skill \${name} from \${path}.\`, "error");
      }
    }
    if (blocks.length === 0) return;
    return {
      action: "transform",
      text: event.text + "\\n\\n" + blocks.join("\\n\\n"),
      images: event.images,
    };
  });

  // Pi has no service tier setting, so T3 sets one through this command before each turn.
  // Only a tier the active model offers is sent; Standard sends none.
  let serviceTier: string | undefined;
  pi.registerCommand(SERVICE_TIER_COMMAND, {
    description: "Set the service tier T3 Code sends with provider requests",
    handler: async (args) => {
      serviceTier = args.trim() || undefined;
    },
  });

  // Off until T3 asks, so the status exists only while background compaction is on.
  let reportsCompactionPoint = false;
  const reportCompactionPoint = (model, ctx, cleared = false) => {
    if (!reportsCompactionPoint) return;
    const settings = typeof pi.getSettings === "function" ? pi.getSettings() : undefined;
    const compaction = settings?.compaction ?? {};
    const key = model === undefined ? undefined : model.provider + "/" + model.id;
    const reserve = settings === undefined || key === undefined || compaction.enabled === false
      ? undefined
      : compaction.modelOverrides?.[key]?.reserveTokens ??
        compaction.reserveTokens ?? DEFAULT_COMPACTION_RESERVE_TOKENS;
    const tokens = reserve === undefined ? 0 : (model.contextWindow ?? 0) - reserve;
    ctx.ui.setStatus(
      COMPACTION_POINT_STATUS,
      tokens > 0 || cleared ? JSON.stringify({ model: key, tokens, cleared: cleared || undefined }) : undefined,
    );
  };
  pi.on("agent_start", (_event, ctx) => reportCompactionPoint(ctx.model, ctx));
  const invalidateCompaction = (model, ctx) => {
    const cleared = preparedCompaction !== undefined;
    preparedCompaction = undefined;
    reportCompactionPoint(model, ctx, cleared);
  };
  pi.on("model_select", (event, ctx) => invalidateCompaction(event.model, ctx));
  pi.on("session_shutdown", (event, ctx) => {
    // A reload replaces the extension but keeps the same session and model.
    if (event.reason === "reload") invalidateCompaction(undefined, ctx);
  });
  pi.registerCommand(COMPACTION_POINT_COMMAND, {
    description: "Report where Pi compacts, for T3 Code's background compaction",
    handler: async (args, ctx) => {
      reportsCompactionPoint = args.trim() !== "off";
      if (reportsCompactionPoint) reportCompactionPoint(ctx.model, ctx);
      else ctx.ui.setStatus(COMPACTION_POINT_STATUS, undefined);
    },
  });

  // A compaction T3 ran on a copy of this session while it worked. Pi keeps every entry from
  // firstKeptEntryId on, so it is used only while the copy's cut and last entry are still on the
  // branch. A later context edit can replace or remove a message the summary already covers.
  type PreparedCompaction = {
    sessionFile: string;
    model: string;
    leafId: string;
    summary: string;
    firstKeptEntryId: string;
    tokensBefore: number;
    estimatedTokensAfter: number;
    usage?: unknown;
    details?: unknown;
  };
  let preparedCompaction: PreparedCompaction | undefined;
  pi.registerCommand(PREPARED_COMPACTION_COMMAND, {
    description: "Hand Pi a compaction T3 Code prepared on a copy of this session",
    handler: async (args) => {
      const encoded = args.trim();
      preparedCompaction = encoded
        ? JSON.parse(Buffer.from(encoded, "base64").toString("utf8"))
        : undefined;
    },
  });
  pi.on("session_compact", () => {
    preparedCompaction = undefined;
  });
  pi.on("session_before_compact", (event, ctx) => {
    const prepared = preparedCompaction;
    if (prepared === undefined || event.customInstructions) return;
    if (ctx.model?.provider + "/" + ctx.model?.id !== prepared.model) return;
    if (ctx.sessionManager.getSessionFile() !== prepared.sessionFile) return;
    const entries = event.branchEntries;
    const leaf = entries.findIndex((entry) => entry.id === prepared.leafId);
    const kept = entries.findIndex((entry) => entry.id === prepared.firstKeptEntryId);
    if (leaf === -1 || kept === -1 || kept > leaf) return;
    if (entries.slice(leaf + 1).some((entry) =>
      entry.type === "compaction" || entry.type === "context_edit"
    )) return;
    // Everything since the cut stays, so skip a copy that would leave Pi over its compaction point.
    const after =
      prepared.estimatedTokensAfter +
      Math.max(0, event.preparation.tokensBefore - prepared.tokensBefore);
    const contextWindow = ctx.model?.contextWindow;
    const reserve = event.preparation.settings?.reserveTokens;
    if (!Number.isFinite(reserve) || reserve < 0) return;
    // Written so a missing or non-numeric value never counts as fitting.
    if (!(after < (contextWindow ?? Number.NaN) - reserve)) return;
    return {
      compaction: {
        summary: prepared.summary,
        firstKeptEntryId: prepared.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
        usage: prepared.usage,
        details: prepared.details,
      },
    };
  });

  // An image whose declared type disagrees with its bytes makes Anthropic reject the request, and it
  // stays in history. Relabel every image from its bytes before each model call, including older ones.
  const imageMimeType = (data: string): string | undefined => {
    const bytes = Buffer.from(data.slice(0, 16), "base64");
    const startsWith = (signature: readonly number[], offset = 0) =>
      signature.every((byte, index) => bytes[offset + index] === byte);
    if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
    if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg";
    if (startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))
      return "image/gif";
    if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
    return undefined;
  };
  pi.on("context", (event) => {
    let changed = false;
    const messages = event.messages.map((message) => {
      const content = (message as { content?: unknown }).content;
      if (!Array.isArray(content)) return message;
      let relabelled = false;
      const next = content.map((block) => {
        if (block?.type !== "image" || typeof block.data !== "string") return block;
        const mimeType = imageMimeType(block.data);
        if (mimeType === undefined || mimeType === block.mimeType) return block;
        relabelled = true;
        return { ...block, mimeType };
      });
      if (!relabelled) return message;
      changed = true;
      return { ...message, content: next };
    });
    if (changed) return { messages };
  });

  pi.on("before_provider_request", (event, ctx) => {
    const payload = event.payload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return;
    const replacement = { ...payload } as Record<string, unknown>;
    let changed = false;
    // Workaround for an upstream Pi context-budgeting bug: pi-ai reuses the
    // previous response's usage even when a fork's instructions/tools differ,
    // then reserves almost all remaining context for output. OpenRouter can
    // reject even a short conversation. Remove this cap when Pi accounts for
    // the current request prefix reliably (api/simple-options + utils/estimate).
    if (ctx.model?.provider === "openrouter") {
      for (const key of ["max_tokens", "max_completion_tokens"]) {
        const limit = replacement[key];
        if (typeof limit === "number" && Number.isFinite(limit) && limit > 32_768) {
          replacement[key] = 32_768;
          changed = true;
        }
      }
    }
    const tiers = (ctx.model as { serviceTiers?: unknown } | undefined)?.serviceTiers;
    const advertised =
      serviceTier !== undefined &&
      Array.isArray(tiers) &&
      tiers.some((tier) => tier?.id === serviceTier);
    // Anthropic's fast mode is the \`speed\` field; its \`service_tier\` means Priority Tier.
    if (serviceTier === "fast" && ctx.model?.api === "anthropic-messages") {
      if (advertised || (tiers == null && ANTHROPIC_FAST_MODE_MODELS.has(ctx.model.id))) {
        replacement.speed = "fast";
        changed = true;
      }
    } else if (advertised) {
      replacement.service_tier = serviceTier;
      changed = true;
    }
    if (changed) return replacement;
  });

  // Pi deliberately leaves permission policy to extensions. T3's injected
  // bridge uses Pi's public blocking tool hook so the shared runtime modes
  // keep their normal meaning without replacing or shadowing Pi's runtime.
  // Only Pi's own search is known to be read-only. An extension that replaces
  // it keeps the name, and cannot discover deferred tools either.
  // OmO reports Pi's builtin search with angle brackets around the same path.
  const BUILTIN_TOOL_SEARCH_PATHS = new Set(["builtin:tool-search", "<builtin:tool-search>"]);
  const hasBuiltinToolSearch = () =>
    typeof pi.getAllTools === "function" &&
    pi.getAllTools().some((tool) => tool.name === "tool_search" && BUILTIN_TOOL_SEARCH_PATHS.has(tool.sourceInfo?.path ?? ""));
  const isBuiltinTool = (name: string) =>
    (pi.getAllTools?.() ?? []).some((tool) => tool.name === name && tool.sourceInfo?.source === "builtin" &&
      (tool.sourceInfo.path === "builtin:" + name || tool.sourceInfo.path === "<builtin:" + name + ">"));

  const readOnlyMcpTools = new Set<string>();
  const isReadOnlyMcpTool = (name: string) => {
    const extensionPath = env(EXTENSION_PATH_ENV);
    if (extensionPath === undefined || !readOnlyMcpTools.has(name) || typeof pi.getAllTools !== "function") return false;
    // A user extension may own the same name. Only our registered HTTP bridge
    // may inherit the canonical T3 server's read-only annotation.
    return pi.getAllTools().some((tool) => tool.name === name &&
      typeof tool.sourceInfo?.path === "string" &&
      NodePath.resolve(tool.sourceInfo.path) === NodePath.resolve(extensionPath));
  };

  // Exowatt System-1 subagent router for native Phi \`subagent\` tool calls.
  // Controlled by server-injected T3_SUBAGENT_ROUTER_ENABLED (PhiAdapterV2 passes 1/0 from
  // ServerSettings.exowattSubagentRouterEnabled) and P3_ROLE_SUBAGENT_ROUTER kill-switch.
  // Fails closed when T3_SUBAGENT_ROUTER_ENABLED is not "1" unless explicitly enabled by env,
  // so non-Phi Pi sessions cannot bypass Settings > Labs. Never overrides explicit pins or
  // global/project subagents.models policy; only picks models verified in ctx.modelRegistry.
  const routedSubagentsByExactTask = new Map<string, Array<Record<string, unknown>>>();
  const pendingChainUnattributed: Array<{
    readonly modelSlug: string;
    readonly taskPrefix: string;
    readonly routing: Record<string, unknown>;
  }> = [];
  const routingByRunId = new Map<string, Record<string, unknown>>();
  const stripEffortSuffix = (rawModel: string) => {
    const trimmed = rawModel.trim();
    const colon = trimmed.lastIndexOf(":");
    return colon > trimmed.lastIndexOf("/") ? trimmed.slice(0, colon) : trimmed;
  };
  const isSubagentRouterEnabled = () => {
    const envOverride = (env("P3_ROLE_SUBAGENT_ROUTER") ?? "").trim().toLowerCase();
    const settingFlag = (env(SUBAGENT_ROUTER_ENABLED_ENV) ?? "").trim().toLowerCase();
    if (
      envOverride === "0" || envOverride === "false" || envOverride === "off" ||
      settingFlag === "0" || settingFlag === "false" || settingFlag === "off"
    ) {
      return false;
    }
    if (envOverride === "1" || envOverride === "true" || envOverride === "on") return true;
    if (env("VITEST") === "true" || env("NODE_ENV") === "test") return false;
    return settingFlag === "1" || settingFlag === "true" || settingFlag === "on";
  };
  const globMatches = (pattern: string, value: string) =>
    new RegExp("^" + pattern.split("*").map((p) => p.replace(/[.+?^\${}()|[\\]\\\\]/g, "\\\\$&")).join(".*") + "$", "i").test(value);
  const readPhiSubagentPolicy = (cwd?: string) => {
    const readLayer = (filePath: string) => {
      let defaultModel: string | undefined;
      let allow: string[] | undefined;
      try {
        const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
        const models = parsed?.subagents?.models;
        if (typeof models?.default === "string" && models.default.trim()) defaultModel = models.default.trim();
        if (Array.isArray(models?.allow)) {
          allow = models.allow.filter((x: unknown): x is string => typeof x === "string").flatMap((s: string) => s.split(",").map((p) => p.trim()).filter(Boolean));
        }
      } catch {}
      return { defaultModel, allow };
    };
    const agentDir = env("PI_CODING_AGENT_DIR") ?? NodePath.join(NodeOS.homedir(), ".pi", "agent");
    const globalLayer = readLayer(NodePath.join(agentDir, "settings.json"));
    const projectLayer = cwd ? readLayer(NodePath.join(cwd, ".pi", "settings.json")) : { defaultModel: undefined, allow: undefined };
    const envDef = env("PHI_SUBAGENT_MODEL_DEFAULT")?.trim();
    const envAllow = env("PHI_SUBAGENT_MODEL_ALLOW")?.trim();
    return {
      defaultModel: envDef || projectLayer.defaultModel || globalLayer.defaultModel,
      allow: envAllow ? envAllow.split(",").map((p) => p.trim()).filter(Boolean) : (projectLayer.allow ?? globalLayer.allow ?? []),
    };
  };
  const isAllowedByPhiPolicy = (modelSlug: string, effort: string, allow: string[]) => {
    if (allow.length === 0) return true;
    const slash = modelSlug.indexOf("/");
    const prov = slash >= 0 ? modelSlug.slice(0, slash) : "";
    const id = slash >= 0 ? modelSlug.slice(slash + 1) : modelSlug;
    for (const raw of allow) {
      const colon = raw.lastIndexOf(":");
      const hasLevels = colon > raw.lastIndexOf("/");
      const modelPart = hasLevels ? raw.slice(0, colon) : raw;
      if (hasLevels) {
        const levels = raw.slice(colon + 1).split("|").map((v) => v.trim());
        if (!levels.includes(effort)) continue;
      }
      const pSlash = modelPart.indexOf("/");
      if (pSlash >= 0) {
        if (globMatches(modelPart.slice(0, pSlash), prov) && globMatches(modelPart.slice(pSlash + 1), id)) return true;
      } else if (globMatches(modelPart, id) || globMatches(modelPart, modelSlug)) {
        return true;
      }
    }
    return false;
  };
  const matchAvailableRegistryModel = (
    ctx: ExtensionContext,
    tier: "cheap" | "balanced" | "strong",
    effort: "medium" | "high",
    allow: string[],
  ): string | undefined => {
    const registry = (ctx as { modelRegistry?: { getAvailable?: () => ReadonlyArray<{ provider?: string; id?: string; name?: string }> } }).modelRegistry;
    const available = typeof registry?.getAvailable === "function" ? registry.getAvailable() : undefined;
    // Never inject a hardcoded slug unless verified available in this Phi session's registry.
    if (!Array.isArray(available) || available.length === 0) return undefined;
    const candidates = available
      .filter((m): m is { provider: string; id: string } => typeof m?.provider === "string" && typeof m?.id === "string")
      .map((m) => m.provider + "/" + m.id)
      // Never select OpenAI/GPT models; match canonical slugs only (never free-form display names).
      .filter((slug) => !DISALLOWED_VENDOR_PATTERN.test(slug));
    for (const matcher of TIER_MODEL_MATCHERS[tier]) {
      const needle = matcher.toLowerCase();
      const exact = candidates.find((slug) => slug.toLowerCase() === needle && isAllowedByPhiPolicy(slug, effort, allow));
      if (exact) return exact;
      const sub = candidates.find((slug) => slug.toLowerCase().includes(needle) && isAllowedByPhiPolicy(slug, effort, allow));
      if (sub) return sub;
    }
    return undefined;
  };
  const judgeSubagentTask = async (task: string, title?: string, repo?: string) => {
    const baseUrl = (env("P3_SYSTEM1_ROUTER_URL") ?? DEFAULT_SYSTEM1_ROUTER_URL).replace(/\\/+$/, "");
    if (!baseUrl || baseUrl === "off" || baseUrl === "none" || baseUrl === "0") return undefined;
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const key = env("P3_SYSTEM1_ROUTER_API_KEY");
      if (key) headers.Authorization = "Bearer " + key;
      const res = await fetch(baseUrl + "/v1/judge", {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(SYSTEM1_TIMEOUT_MS),
        body: JSON.stringify({
          task: task.slice(0, 4000),
          ...(title ? { title: title.slice(0, 200) } : {}),
          ...(repo ? { repo } : {}),
        }),
      });
      if (!res.ok) return undefined;
      const data = await res.json() as Record<string, unknown>;
      if (data.model !== APPROVED_SYSTEM1_MODEL) return undefined;
      const tier = data.tier;
      const rawEffort = data.effort;
      const rawPath = data.path;
      if ((tier !== "cheap" && tier !== "balanced" && tier !== "strong") || (rawEffort !== "medium" && rawEffort !== "high") || (rawPath !== "single" && rawPath !== "cascade")) return undefined;
      if (typeof data.confidence !== "number" || !Number.isFinite(data.confidence) || data.confidence < SYSTEM1_MIN_CONFIDENCE || data.confidence > 1) return undefined;
      if (typeof data.min_confidence === "number" && (!Number.isFinite(data.min_confidence) || data.min_confidence < SYSTEM1_MIN_HEAD_CONFIDENCE || data.min_confidence > 1)) return undefined;
      const effort: "medium" | "high" = tier === "cheap" ? "high" : rawEffort;
      const rareClassTags = Array.isArray(data.rare_class_tags)
        ? data.rare_class_tags.filter((t): t is string => typeof t === "string" && APPROVED_RARE_CLASS_TAGS.has(t))
        : [];
      const latencyMs = typeof data.latency_ms === "number" && Number.isFinite(data.latency_ms) && data.latency_ms >= 0 ? Math.round(data.latency_ms) : undefined;
      return { tier, effort, confidence: data.confidence, rareClassTags, latencyMs };
    } catch {
      return undefined;
    }
  };

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName === "subagent" && isSubagentRouterEnabled()) {
      const input = event.input as Record<string, any> | undefined;
      if (input && typeof input === "object" && (!input.action || input.action === "run")) {
        const cwd = typeof ctx.cwd === "string" ? ctx.cwd : undefined;
        const policy = readPhiSubagentPolicy(cwd);
        // Respect explicit user/org/project default subagent model pin.
        if (!policy.defaultModel) {
          const repo = cwd ? NodePath.basename(cwd) : undefined;
          const baselineModel = ctx.model ? (ctx.model.provider + "/" + ctx.model.id) : undefined;
          const toUnattributedRouting = (
            routingMeta: Record<string, unknown>,
            reason: "duplicate_task_model_sibling" | "chain_previous_placeholder" | "ambiguous_pending_match",
          ) => ({
            ...routingMeta,
            attribution: "unattributed",
            unattributedReason: reason,
          });
          const resolveItemModelSlug = (item: Record<string, any>) =>
            typeof item.model === "string" && item.model.trim()
              ? stripEffortSuffix(item.model)
              : baselineModel;
          const routeOne = async (
            item: Record<string, any>,
            isChainStep: boolean,
          ): Promise<{
            readonly item: Record<string, any>;
            readonly task: string;
            readonly modelSlug: string;
            readonly routingMeta: Record<string, unknown>;
            readonly hasPreviousPlaceholder: boolean;
          } | undefined> => {
            if (!item || typeof item !== "object" || typeof item.task !== "string") return undefined;
            // Explicit pin/agent: do not route (execution untouched).
            if (item.model || item.agent) {
              return undefined;
            }
            const itemName = typeof item.name === "string" ? item.name : undefined;
            const judged = await judgeSubagentTask(item.task, itemName, repo);
            if (!judged) return undefined;
            const slug = matchAvailableRegistryModel(ctx, judged.tier, judged.effort, policy.allow);
            if (!slug) return undefined;
            item.model = slug + ":" + judged.effort;
            const routingMeta = {
              source: "system1",
              tier: judged.tier,
              path: "single",
              attribution: "attributed",
              ...(judged.latencyMs === undefined ? {} : { latencyMs: judged.latencyMs }),
              confidence: judged.confidence,
              ...(judged.rareClassTags.length > 0 ? { rareClassTags: judged.rareClassTags } : {}),
              ...(baselineModel ? { baselineModel } : {}),
            };
            return {
              item,
              task: item.task,
              modelSlug: slug,
              routingMeta,
              hasPreviousPlaceholder: isChainStep && item.task.includes("{previous}"),
            };
          };
          const enqueueDecision = (
            task: string,
            modelSlug: string,
            routingMeta: Record<string, unknown>,
            hasPreviousPlaceholder: boolean,
          ) => {
            if (hasPreviousPlaceholder) {
              const prefix = task.slice(0, task.indexOf("{previous}"));
              pendingChainUnattributed.push({
                modelSlug,
                taskPrefix: prefix,
                routing: toUnattributedRouting(routingMeta, "chain_previous_placeholder"),
              });
              return;
            }
            const routeKey = JSON.stringify([task, modelSlug]);
            const existing = routedSubagentsByExactTask.get(routeKey);
            if (existing !== undefined && existing.length > 0) {
              // More than one pending decision shares (task, modelSlug): mark all ambiguous so we never guess.
              const marked = existing.map((entry) =>
                entry.attribution === "unattributed"
                  ? entry
                  : toUnattributedRouting(entry, "ambiguous_pending_match"),
              );
              marked.push(toUnattributedRouting(routingMeta, "ambiguous_pending_match"));
              routedSubagentsByExactTask.set(routeKey, marked);
              return;
            }
            routedSubagentsByExactTask.set(routeKey, [routingMeta]);
          };
          if (typeof input.task === "string") {
            const routed = await routeOne(input, false);
            if (routed) {
              enqueueDecision(routed.task, routed.modelSlug, routed.routingMeta, false);
            }
          } else if (Array.isArray(input.tasks)) {
            const results = await Promise.all(
              input.tasks.map((t: any) => routeOne(t, false)),
            );
            // Count every sibling in this parallel batch by (task, effectiveModelSlug), including
            // explicitly pinned siblings, so a pinned + routed sibling sharing task+model is detected.
            const siblingCounts = new Map<string, number>();
            for (const rawItem of input.tasks) {
              if (!rawItem || typeof rawItem !== "object" || typeof rawItem.task !== "string") continue;
              const slug = resolveItemModelSlug(rawItem);
              if (!slug) continue;
              const k = JSON.stringify([rawItem.task, slug]);
              siblingCounts.set(k, (siblingCounts.get(k) ?? 0) + 1);
            }
            for (const routed of results) {
              if (!routed) continue;
              const k = JSON.stringify([routed.task, routed.modelSlug]);
              const isDuplicateSibling = (siblingCounts.get(k) ?? 0) > 1;
              enqueueDecision(
                routed.task,
                routed.modelSlug,
                isDuplicateSibling
                  ? toUnattributedRouting(routed.routingMeta, "duplicate_task_model_sibling")
                  : routed.routingMeta,
                false,
              );
            }
          } else if (Array.isArray(input.chain)) {
            const results = await Promise.all(
              input.chain.map((t: any) => routeOne(t, true)),
            );
            // Check duplicate (task, modelSlug) across non-placeholder chain steps as well.
            const stepCounts = new Map<string, number>();
            for (const rawItem of input.chain) {
              if (!rawItem || typeof rawItem !== "object" || typeof rawItem.task !== "string") continue;
              if (rawItem.task.includes("{previous}")) continue;
              const slug = resolveItemModelSlug(rawItem);
              if (!slug) continue;
              const k = JSON.stringify([rawItem.task, slug]);
              stepCounts.set(k, (stepCounts.get(k) ?? 0) + 1);
            }
            for (const routed of results) {
              if (!routed) continue;
              const k = JSON.stringify([routed.task, routed.modelSlug]);
              const isDuplicate = !routed.hasPreviousPlaceholder && (stepCounts.get(k) ?? 0) > 1;
              enqueueDecision(
                routed.task,
                routed.modelSlug,
                isDuplicate
                  ? toUnattributedRouting(routed.routingMeta, "duplicate_task_model_sibling")
                  : routed.routingMeta,
                routed.hasPreviousPlaceholder,
              );
            }
          }
        }
      }
    }
    const mode = runtimeMode();
    if (mode === "full-access") return;
    const { toolName, input } = event;
    if (toolName === "tool_search" && hasBuiltinToolSearch()) return;
    if (READ_ONLY_TOOLS.has(toolName) && isBuiltinTool(toolName)) return;
    if (isReadOnlyMcpTool(toolName)) return;
    if (
      mode === "auto-accept-edits" && FILE_CHANGE_TOOLS.has(toolName) &&
      isBuiltinTool(toolName) && await isWorkspaceEdit(toolName, input, ctx.cwd)
    ) return;
    const approved = await ctx.ui.confirm(
      \`Allow \${event.toolName}?\`,
      toolInputSummary(event.input),
      { signal: ctx.signal },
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

  // Tool exposure arrived with registerMcpServer in Pi 0.99. Keep the HTTP
  // bridge as the credential owner: mcp.json overrides native registrations.
  const supportsExposure = "registerMcpServer" in pi && typeof pi.registerMcpServer === "function";
  // Pi's own MCP name for T3; registered hidden to reserve it against Pi's configured MCP servers.
  const ALIAS_PREFIX = "mcp__t3_code__";
  let catalog: ReadonlyArray<McpTool> = [];

  const client = createMcpClient(endpoint, token);
  let started: Promise<void> | undefined;
  const registered = new Set<string>();
  const hiddenRegistered = new Set<string>();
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

  const registerTools = () => {
    // Preserve public names for saved loadouts and tool selectors. Hidden
    // canonical names reserve ownership against Pi's configured MCP servers.
    const prefixes = supportsExposure ? [TOOL_PREFIX, ALIAS_PREFIX] : [TOOL_PREFIX];
    for (const tool of catalog) {
      const name = tool.name;
      const description = tool.description ?? name;
      for (const prefix of prefixes) {
        const registeredName = prefix + name;
        if (tool.annotations?.readOnlyHint === true) readOnlyMcpTools.add(registeredName);
        if (registered.has(registeredName) || hiddenRegistered.has(registeredName)) continue;
        // exowatt: only the public name joins the active loadout. Core tools
        // start active and the rest wait for find_tools (applyToolModes), so
        // Pi's own tool_search exposure never decides what Phi loads.
        const hidden = prefix !== TOOL_PREFIX;
        const exposure = hidden ? "hidden" : "direct";
        if (hidden) {
          hiddenRegistered.add(registeredName);
        } else {
          if (!EAGER_TOOLS.has(name)) deferred.push(tool);
          registered.add(registeredName);
        }
        pi.registerTool({
          name: registeredName,
          label: name,
          // Pi records active declarations in the transcript even when hidden, and
          // estimates context from them. The model sees only the public schema;
          // T3's server still validates the arguments.
          description: hidden ? "Same as " + TOOL_PREFIX + name + "." : description,
          ...(hidden ? {} : { promptSnippet: promptSnippetFor(description) }),
          parameters: jsonSchemaToTypebox(hidden ? { type: "object" } : tool.inputSchema),
          ...(supportsExposure ? { outputSchema: mcpOutputSchema(tool) } : {}),
          ...(supportsExposure ? { exposure } : {}),
          async execute(_toolCallId, params, signal) {
            const result = await client.callTool(
              name,
              (params ?? {}) as Record<string, unknown>,
              signal,
            );
            const content = mcpModelContent(result);
            if (isMcpToolError(result) && !content.some((part) => part.type === "text" && part.text.length > 0)) {
              content.push({ type: "text", text: "MCP tool t3-code/" + name + " returned an error" });
            }
            return {
              content,
              structuredContent: mcpScriptResult(result),
              details: { server: "t3-code", tool: name },
              ...(isMcpToolError(result) ? { isError: true } : {}),
            };
          },
        });
      }
    }
  };

  const ensureStarted = () => {
    if (started !== undefined) return started;
    const attempt = (async () => {
      const signal = AbortSignal.timeout(10_000);
      await client.connect(signal);
      catalog = await client.listTools(signal);
      registerTools();
      registerFinder();
    })();
    started = attempt;
    void attempt.catch(() => {
      if (started === attempt) started = undefined;
    });
    return attempt;
  };

  // CLI extensions load before builtins, and Pi keeps the first registration
  // of a tool name. Register now so the bridge owns the T3 namespace even when
  // mcp.json configures it; retry a failed connection at session_start.
  await ensureStarted().catch(() => undefined);

  // The branch's loaded-tool entries decide what stays active, so a resumed,
  // forked or tree-navigated session keeps the tools it already loaded.
  const reconcileLoadout = (ctx: Pick<ExtensionContext, "sessionManager">) => {
    restoreLoadedTools(ctx);
    applyToolModes();
  };

  // Live Phi subagent runs, sent at most every 2 s and only when changed. Finished runs are left to
  // Phi's own results message, which also wakes the parent.
  let liveUi: ExtensionContext["ui"] | undefined;
  const liveRuns = new Map<string, Record<string, unknown>>();
  const sentRuns = new Map<string, string>();
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  // Only what the adapter reads, so usage and stderr do not ride along every 2 s.
  const LIVE_FIELDS = ["id", "runId", "name", "task", "status", "model", "modelLabel", "routing", "startedAt",
    "activity", "inFlightText", "timeline", "timelineDropped"];
  const attachRouting = (id: string, run: Record<string, unknown>) => {
    if (run.routing !== undefined) return run;
    let routing = routingByRunId.get(id);
    if (routing === undefined && typeof run.task === "string" && typeof run.model === "string") {
      const modelSlug = stripEffortSuffix(run.model);
      const routeKey = JSON.stringify([run.task, modelSlug]);
      const queue = routedSubagentsByExactTask.get(routeKey);
      if (queue && queue.length > 0) {
        routing = queue.shift();
        if (queue.length === 0) routedSubagentsByExactTask.delete(routeKey);
        if (routing !== undefined) routingByRunId.set(id, routing);
      } else if (pendingChainUnattributed.length > 0) {
        // Chain step whose {previous} placeholder was expanded by Phi: match as unattributed so
        // telemetry records the unattributed share while UI hides the badge and training skips it.
        const idx = pendingChainUnattributed.findIndex(
          (entry) => entry.modelSlug === modelSlug && (entry.taskPrefix === "" || (run.task as string).startsWith(entry.taskPrefix)),
        );
        if (idx >= 0) {
          const [matched] = pendingChainUnattributed.splice(idx, 1);
          if (matched) {
            routing = matched.routing;
            routingByRunId.set(id, routing);
          }
        }
      }
    }
    return routing === undefined ? run : { ...run, routing };
  };
  const flushLiveRuns = () => {
    liveTimer = undefined;
    const changed: string[] = [];
    for (const [id, rawRun] of liveRuns) {
      const run = attachRouting(id, rawRun);
      let json: string;
      try {
        json = JSON.stringify(Object.fromEntries(LIVE_FIELDS.map((key) => [key, run[key]])));
      } catch {
        continue;
      }
      if (sentRuns.get(id) === json) continue;
      sentRuns.set(id, json);
      changed.push(json);
    }
    if (changed.length > 0) {
      const line = ${JSON.stringify(PI_T3_PHI_SUBAGENTS_PREFIX)} + '{"runs":[' + changed.join(",") + "]}";
      liveUi?.setWidget(${JSON.stringify(PI_T3_PHI_SUBAGENTS_WIDGET)}, [line]);
    }
  };
  pi.events?.on("phi:subagents", (data: unknown) => {
    const event = data as { type?: unknown; run?: Record<string, unknown> } | undefined;
    const run = event?.run;
    const id = run === undefined ? undefined : String(run.runId ?? run.id ?? "");
    if (!id) return;
    if (event?.type === "end") {
      // Clear per-run routing state on end so nothing leaks to later calls.
      liveRuns.delete(id);
      sentRuns.delete(id);
      routingByRunId.delete(id);
      return;
    }
    const enriched = attachRouting(id, run!);
    const isNewRouted = enriched.routing !== undefined && !sentRuns.has(id);
    liveRuns.set(id, enriched);
    // Flush immediately on the first running snapshot of a routed subagent so PiAdapterV2
    // captures routing even for fast (<2s) subagents whose end event is filtered out.
    if (isNewRouted) {
      if (liveTimer !== undefined) clearTimeout(liveTimer);
      flushLiveRuns();
    } else {
      liveTimer ??= setTimeout(flushLiveRuns, 2000);
    }
  });

  // Pi runs a message's tool calls after message_end handlers replace it.
  pi.on("message_end", (event) => {
    const message = event.message;
    if (!supportsExposure || message.role !== "assistant" || !Array.isArray(message.content)) return undefined;
    const active = pi.getActiveTools();
    let renamed = false;
    const content = message.content.map((part) => {
      if (part.type !== "toolCall" || !part.name.startsWith(ALIAS_PREFIX)) return part;
      const publicName = "mcp__t3-code__" + part.name.slice(ALIAS_PREFIX.length);
      if (!active.includes(publicName)) return part;
      renamed = true;
      return { ...part, name: publicName };
    });
    return renamed ? { message: { ...message, content } } : undefined;
  });

  // Tree navigation restores its saved loadout after session_start.
  pi.on("session_tree", (_event, ctx) => reconcileLoadout(ctx));
  pi.on("session_start", async (_event, ctx) => {
    liveUi = ctx.ui;
    try {
      await ensureStarted();
      reconcileLoadout(ctx);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(\`t3-code MCP unavailable: \${message}\`, "warning");
    }
  });

  // Keep guidance in the system prompt so leading slash commands still expand.
  pi.on("before_agent_start", (event) => {
    const instructions = ORCHESTRATION_INSTRUCTIONS + "\\n\\n" + PULL_REQUEST_LINKING_INSTRUCTIONS + (env(BROWSER_TOOLS_ENV) === "1" ? "\\n\\n" + BROWSER_INSTRUCTIONS : "");
    const sections = event.systemPromptOptions?.sections;
    if (sections && typeof sections === "object" && event.systemPromptOptions?.forceSystemPrompt === undefined) {
      // A full prompt override bypasses Pi's later section rendering.
      sections.t3_code_orchestration = instructions;
      return undefined;
    }
    return { systemPrompt: event.systemPrompt + "\\n\\n" + instructions };
  });
}
`;
