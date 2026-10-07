import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";

import {
  PI_T3_EAGER_TOOLS,
  PI_T3_FIND_TOOLS_NAME,
  PI_T3_LOADED_TOOL_ENTRY,
  PI_T3_MCP_EXTENSION_SOURCE,
  PI_T3_ORCHESTRATION_INSTRUCTIONS,
} from "./piT3McpExtensionSource.ts";

type RequestHook = (
  event: { payload: unknown },
  ctx: { model: { provider: string } },
) => Record<string, unknown> | undefined;

async function loadRequestHook(): Promise<RequestHook> {
  const handlers = new Map<string, RequestHook>();
  // Execute the shipped extension with MCP disabled; this path needs no Typebox.
  const source = NodeModule.stripTypeScriptTypes(
    PI_T3_MCP_EXTENSION_SOURCE.replace('import { Type } from "typebox";', "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    process: { env: {} },
    pi: { on: (name: string, handler: RequestHook) => handlers.set(name, handler) },
  });
  const hook = handlers.get("before_provider_request");
  assert.isDefined(hook);
  return hook!;
}

describe("Pi upstream output-budget workaround", () => {
  it.each(["max_tokens", "max_completion_tokens"])(
    "caps %s without changing the conversation or tools",
    async (key) => {
      const hook = await loadRequestHook();
      const payload = {
        model: "moonshotai/kimi-k2.6",
        messages: [{ role: "user", content: "hello" }],
        tools: [{ type: "function", function: { name: "read" } }],
        [key]: 231_969,
      };
      const result = hook({ payload }, { model: { provider: "openrouter" } });
      assert.equal(result?.[key], 32_768);
      assert.strictEqual(result?.messages, payload.messages);
      assert.strictEqual(result?.tools, payload.tools);
      assert.equal(result?.model, payload.model);
      assert.equal(payload[key], 231_969);
    },
  );

  it("preserves smaller budgets and other providers' payloads", async () => {
    const hook = await loadRequestHook();
    for (const payload of [{ max_tokens: 8192 }, { max_completion_tokens: 32_768 }, {}, null]) {
      assert.isUndefined(hook({ payload }, { model: { provider: "openrouter" } }));
    }
    assert.isUndefined(
      hook({ payload: { max_tokens: 231_969 } }, { model: { provider: "anthropic" } }),
    );
  });
});

type RegisteredTool = {
  name: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }> }>;
};

const FAKE_MCP_TOOLS = [
  {
    name: "delegate_task",
    description: "Delegate one task to a child agent of this thread. More detail.",
  },
  { name: "t3_thread_read", description: "Read a thread." },
  { name: "t3_thread_launch", description: "Create an ordinary top-level thread." },
  { name: "preview_open", description: "Open the shared preview." },
  { name: "schedule_task", description: "Create persistent recurring work in the app scheduler." },
  { name: "settings_update", description: "Change server settings with a sparse patch." },
  { name: "theme_set", description: "Set this environment's theme." },
];

async function loadExtensionWithTools(branch: unknown[] = []) {
  const tools = new Map<string, RegisteredTool>();
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const appended: Array<{ type: string; data: unknown }> = [];
  let active: string[] = [];
  const fetch = async (_url: string, init: { body: string }) => {
    const request = JSON.parse(init.body) as { id?: number; method: string };
    const result = request.method === "tools/list" ? { tools: FAKE_MCP_TOOLS } : {};
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
      headers: { "content-type": "application/json" },
    });
  };
  const pi = {
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) =>
      handlers.set(name, handler),
    registerTool: (tool: RegisteredTool) => {
      tools.set(tool.name, tool);
      active.push(tool.name);
    },
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => {
      active = [...names];
    },
    appendEntry: (type: string, data: unknown) => appended.push({ type, data }),
  };
  const typebox = {
    Unsafe: (schema: unknown) => schema,
    Object: () => ({}),
    String: () => ({}),
    Integer: () => ({}),
    Optional: (value: unknown) => value,
  };
  const source = NodeModule.stripTypeScriptTypes(
    PI_T3_MCP_EXTENSION_SOURCE.replace('import { Type } from "typebox";', "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    process: { env: { T3_MCP_URL: "http://mcp.test/mcp", T3_MCP_BEARER_TOKEN: "token" } },
    pi,
    fetch,
    Response,
    AbortSignal,
    Type: typebox,
  });
  await handlers.get("session_start")!(
    {},
    {
      ui: { notify: () => undefined },
      sessionManager: { getBranch: () => branch },
    },
  );
  return { tools, handlers, appended, active: () => active };
}

describe("Pi t3-code tool deferral", () => {
  it("sends only core tools and the finder until a tool is loaded", async () => {
    const { tools, appended, active } = await loadExtensionWithTools();
    assert.deepEqual(active(), [
      "mcp__t3-code__delegate_task",
      "mcp__t3-code__t3_thread_read",
      PI_T3_FIND_TOOLS_NAME,
    ]);
    assert.equal(
      tools.get("mcp__t3-code__delegate_task")?.promptSnippet,
      "Delegate one task to a child agent of this thread.",
    );
    assert.isUndefined(tools.get("mcp__t3-code__delegate_task")?.promptGuidelines);
    const finder = tools.get(PI_T3_FIND_TOOLS_NAME)!;
    assert.include(
      finder.description,
      "t3_thread_launch, preview_open, schedule_task, settings_update, theme_set",
    );

    const exact = await finder.execute("1", { query: "mcp__t3-code__schedule_task, theme_set" });
    assert.include(exact.content[0]!.text, "mcp__t3-code__schedule_task, mcp__t3-code__theme_set");
    assert.includeMembers(active(), ["mcp__t3-code__schedule_task", "mcp__t3-code__theme_set"]);
    assert.notInclude(active(), "mcp__t3-code__settings_update");
    assert.deepEqual(
      appended.map((entry) => entry.data),
      [{ tool: "schedule_task" }, { tool: "theme_set" }],
    );

    await finder.execute("2", { query: "server settings" });
    assert.include(active(), "mcp__t3-code__settings_update");

    const repeat = await finder.execute("3", { query: "settings", limit: 1 });
    assert.include(repeat.content[0]!.text, "No t3-code tool matched");
  });

  it("keeps tools a resumed session already loaded", async () => {
    const { active } = await loadExtensionWithTools([
      { type: "custom", customType: PI_T3_LOADED_TOOL_ENTRY, data: { tool: "schedule_task" } },
    ]);
    assert.include(active(), "mcp__t3-code__schedule_task");
    assert.notInclude(active(), "mcp__t3-code__theme_set");
  });

  it("keeps every core tool name on the t3-code MCP surface", () => {
    for (const name of PI_T3_EAGER_TOOLS) assert.match(name, /^[a-z0-9_]+$/);
  });
});

describe("Pi orchestration instructions", () => {
  it("keeps the shared hard rules in compact form", () => {
    for (const rule of [
      "Use native subagent tools only for same-provider work they support",
      "never replace delegation with thread creation",
      "only when the user explicitly asks for separate/new/top-level threads",
      'never merely for "subagent" or parallel delegated work',
      "Omitting it selects root, not your worktree",
      "check `t3_thread_list` before retrying",
      "[title](p3://thread/<threadId>)",
      "Register every pull request you open with `link_pull_request`",
      "full GitHub URL, never a bare number",
    ]) {
      assert.include(PI_T3_ORCHESTRATION_INSTRUCTIONS, rule);
    }
  });

  it("appends the compact rules, not the shared harness notes, to Pi's system prompt", async () => {
    const { handlers } = await loadExtensionWithTools();
    const result = handlers.get("before_agent_start")!({ systemPrompt: "Base." }, {}) as {
      systemPrompt: string;
    };
    assert.equal(result.systemPrompt, `Base.\n\n${PI_T3_ORCHESTRATION_INSTRUCTIONS}`);
    assert.notInclude(result.systemPrompt, "ACP fallback");
  });
});
