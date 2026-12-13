// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";

import {
  PI_T3_EAGER_TOOLS,
  PI_T3_FIND_TOOLS_NAME,
  PI_T3_LOADED_TOOL_ENTRY,
  PI_T3_MCP_EXTENSION_SOURCE,
  PI_T3_ORCHESTRATION_INSTRUCTIONS,
  PI_T3_PHI_SUBAGENTS_PREFIX,
  PI_T3_PHI_SUBAGENTS_WIDGET,
  PI_T3_SERVICE_TIER_COMMAND,
} from "./mcpExtensionSource.ts";
import { loadMcpBridge } from "./mcpBridge.testkit.ts";

type RequestHook = (
  event: { payload: unknown },
  ctx: { model: { provider: string; serviceTiers?: ReadonlyArray<{ id: string }> } },
) => Record<string, unknown> | undefined;

type CommandHandler = (args: string) => Promise<void>;

interface SkillCommand {
  readonly name: string;
  readonly source: string;
  readonly sourceInfo: { readonly path: string };
}

type InputHook = (
  event: { text: string; images?: ReadonlyArray<unknown> },
  ctx: { ui: { notify: (message: string, level: string) => void } },
) => Promise<{ action: string; text: string; images?: ReadonlyArray<unknown> } | undefined>;

async function loadHooks(
  commands: ReadonlyArray<SkillCommand> = [],
  argv: ReadonlyArray<string> = [],
) {
  const handlers = new Map<string, unknown>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    process: { env: {}, argv },
    NodeFSP,
    NodePath,
    stripFrontmatter: (content: string) => content,
    pi: {
      on: (name: string, handler: unknown) => handlers.set(name, handler),
      registerCommand: () => {},
      getCommands: () => commands,
    },
  });
  return handlers;
}

describe("Pi orchestration prompt section", () => {
  it.each([
    {
      name: "on Pi builds without prompt sections",
      events: [
        { systemPrompt: "base" },
        { systemPrompt: "base", systemPromptOptions: {} },
        { systemPrompt: "base", systemPromptOptions: { sections: null } },
      ],
    },
    {
      name: "when an earlier extension forces the system prompt",
      events: [
        {
          systemPrompt: "forced",
          systemPromptOptions: { sections: {}, forceSystemPrompt: "forced" },
        },
      ],
    },
  ])("appends guidance $name", async ({ events }) => {
    const bridge = await loadMcpBridge();
    const hook = bridge.handlers.get("before_agent_start")!;
    for (const event of events) {
      const result = await hook(event, { ui: { notify: assert.fail } });
      assert.isDefined(result);
      assert.isTrue(result!.systemPrompt.startsWith(`${event.systemPrompt}\n\n`));
      assert.include(result!.systemPrompt, "orchestrator_capabilities");
    }
  });
});

describe("Pi project trust", () => {
  it.each([
    { name: "a trusted folder", trusted: true, argv: [], notices: 0 },
    { name: "an untrusted folder", trusted: false, argv: [], notices: 1 },
    { name: "--no-approve", trusted: false, argv: ["--approve", "-na"], notices: 0 },
  ])("sends $notices trust notice per session for $name", async ({ trusted, argv, notices }) => {
    const sent: string[] = [];
    const ctx = {
      cwd: "/repo",
      isProjectTrusted: () => trusted,
      ui: { notify: (message: string) => sent.push(message) },
    };
    // Pi reruns extension factories on session replacement without asking about trust again.
    for (const _session of [1, 2]) {
      const handlers = (await loadHooks([], ["node", "pi", ...argv])) as Map<
        string,
        (event: unknown, ctx: unknown) => unknown
      >;
      for (const _turn of [1, 2]) await handlers.get("before_agent_start")!({}, ctx);
    }
    assert.equal(sent.length, notices * 2);
    for (const message of sent)
      assert.include(message, "for /repo because the folder is not trusted");
  });
});

describe("Phi live subagent feed", () => {
  it("forwards changed running runs as a hidden widget and drops finished ones", async () => {
    let feed: ((event: unknown) => void) | undefined;
    let flush: (() => void) | undefined;
    const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    const source = NodeModule.stripTypeScriptTypes(
      PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default async function",
        "async function",
      ),
    );
    await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
      process: { env: { T3_MCP_URL: "http://t3.invalid/mcp", T3_MCP_BEARER_TOKEN: "x" }, argv: [] },
      setTimeout: (callback: () => void) => (flush = callback),
      pi: {
        on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) =>
          handlers.set(name, handler),
        events: { on: (_channel: string, handler: (event: unknown) => void) => (feed = handler) },
        registerCommand: () => {},
        getCommands: () => [],
      },
    });
    const widgets: Array<[string, ReadonlyArray<string>]> = [];
    await handlers.get("session_start")!(
      {},
      {
        ui: {
          notify: () => {},
          setWidget: (key: string, lines: string[]) => widgets.push([key, lines]),
        },
      },
    );
    const run = {
      id: "r1",
      name: "a",
      task: "t",
      status: "running",
      usage: { cost: 1 },
      timeline: [],
    };
    const sent = () =>
      widgets.map(([key, [line]]) => {
        assert.equal(key, PI_T3_PHI_SUBAGENTS_WIDGET);
        return JSON.parse(line!.slice(PI_T3_PHI_SUBAGENTS_PREFIX.length)).runs;
      });
    feed!({ type: "event", run });
    flush!();
    flush!(); // unchanged: nothing new
    assert.deepEqual(sent(), [
      [{ id: "r1", name: "a", task: "t", status: "running", timeline: [] }],
    ]);
    feed!({ type: "end", run: { ...run, status: "done" } });
    flush!();
    assert.equal(widgets.length, 1);
  });
});

describe("Pi MCP tool results", () => {
  it("returns mixed screenshot blocks and typed script output without repeating structured text", async () => {
    const content = [
      { type: "text", text: "Browser screenshot" },
      { type: "image", data: "AAAA", mimeType: "image/png", _meta: { private: true } },
      { type: "text", text: "Screenshot captured" },
    ] as const;
    const result = { content, structuredContent: { count: 2 }, _meta: { private: true } };
    const bridge = await loadMcpBridge({ modern: true, result });
    const tool = bridge.tools.find((tool) => tool.name === "mcp__t3-code__preview_snapshot")!;
    const output = await tool.execute("snapshot", {});
    assert.deepEqual(output.content, [
      content[0],
      { type: "image", data: "AAAA", mimeType: "image/png" },
      content[2],
    ]);
    assert.deepEqual(output.structuredContent, { content, structuredContent: { count: 2 } });
    assert.deepEqual(tool.outputSchema, {
      type: "object",
      properties: {
        content: { type: "array", items: { type: "object" } },
        structuredContent: { type: "object", properties: { count: { type: "number" } } },
        isError: { type: "boolean" },
        _meta: { type: "object" },
      },
      required: ["content"],
    });
  });

  it.each([false, true])(
    "preserves image-only results and error status, isError=%s",
    async (isError) => {
      const image = { type: "image", data: "AAAA", mimeType: "image/png" };
      const result = { content: [image], isError };
      const bridge = await loadMcpBridge({ result });
      const output = await bridge.tools[0]!.execute("image", {});
      assert.deepEqual(output.content[0], image);
      assert.equal(output.content.length, isError ? 2 : 1);
      if (isError) assert.include(output.content[1]?.text ?? "", "returned an error");
      assert.equal(output.isError, isError ? true : undefined);
      assert.deepEqual(output.structuredContent, result);
    },
  );

  it("uses structured output as model text when content is empty", async () => {
    const result = { content: [], structuredContent: { count: 2 } };
    const bridge = await loadMcpBridge({ result });
    const output = await bridge.tools[0]!.execute("structured", {});
    assert.deepEqual(output.content, [{ type: "text", text: '{"count":2}' }]);
    assert.deepEqual(output.structuredContent, result);
  });
});

describe("Pi t3-code tool deferral", () => {
  const sessionContext = (branch: ReadonlyArray<unknown> = []) => ({
    model: { api: "anthropic-messages" },
    ui: { notify: () => undefined },
    sessionManager: { getBranch: () => branch },
  });
  const CORE = [
    "mcp__t3-code__orchestrator_capabilities",
    "mcp__t3-code__delegate_task",
    "mcp__t3-code__task_status",
  ];

  it.each([false, true])(
    "activates only core tools and the finder at session start (modern Pi: %s)",
    async (modern) => {
      const bridge = await loadMcpBridge({ modern, toolSearchAvailable: modern });
      await bridge.handlers.get("session_start")!({ systemPrompt: "" }, sessionContext());
      assert.deepEqual(bridge.getActiveTools(), ["read", ...CORE, PI_T3_FIND_TOOLS_NAME]);
      const publicTools = bridge.tools.filter(
        (tool) => tool.name.startsWith("mcp__t3-code__") && tool.name !== PI_T3_FIND_TOOLS_NAME,
      );
      assert.equal(publicTools.length, 4);
      // Pi's own tool_search exposure never decides the loadout: public tools are
      // plain ("direct") registrations and only applyToolModes withholds them.
      assert.isTrue(
        publicTools.every((tool) =>
          modern ? tool.exposure === "direct" : tool.exposure === undefined,
        ),
      );
      assert.equal(
        bridge.tools.filter((tool) => tool.exposure === "hidden").length,
        modern ? 4 : 0,
      );
      const delegate = bridge.tools.find((tool) => tool.name === "mcp__t3-code__delegate_task");
      assert.equal(delegate?.promptSnippet, "Delegate work to another agent.");
      assert.isUndefined(delegate?.promptGuidelines);
      assert.equal(bridge.servers.length, 0);
    },
  );

  it("loads deferred tools by exact name or keyword and persists them as session entries", async () => {
    const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, sessionContext());
    const finder = bridge.tools.find((tool) => tool.name === PI_T3_FIND_TOOLS_NAME);
    assert.isDefined(finder);
    assert.include(finder!.description, "preview_snapshot");

    const exact = await finder!.execute("1", { query: "mcp__t3-code__preview_snapshot" });
    assert.include(exact.content[0]?.text ?? "", "mcp__t3-code__preview_snapshot");
    assert.include(bridge.getActiveTools(), "mcp__t3-code__preview_snapshot");
    assert.deepEqual(
      bridge.appended.map((entry) => [entry.type, entry.data]),
      [[PI_T3_LOADED_TOOL_ENTRY, { tool: "preview_snapshot" }]],
    );
    const result = await bridge.tools
      .find((tool) => tool.name === "mcp__t3-code__preview_snapshot")!
      .execute("call-1", { depth: 2 });
    assert.equal(result.content[0]?.text, "browser snapshot");

    const repeat = await finder!.execute("2", { query: "browser", limit: 1 });
    assert.include(repeat.content[0]?.text ?? "", "No t3-code tool matched");
  });

  it("keeps tools a resumed or tree-navigated session already loaded", async () => {
    const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
    const loadedEntry = {
      type: "custom",
      customType: PI_T3_LOADED_TOOL_ENTRY,
      data: { tool: "preview_snapshot" },
    };
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      sessionContext([loadedEntry]),
    );
    assert.include(bridge.getActiveTools(), "mcp__t3-code__preview_snapshot");

    // Tree navigation restores Pi's saved loadout; the branch decides again.
    bridge.restoreActiveTools(["read", "mcp__t3-code__preview_snapshot"]);
    await bridge.handlers.get("session_tree")!({ systemPrompt: "" }, sessionContext([]));
    assert.deepEqual(bridge.getActiveTools(), ["read", ...CORE, PI_T3_FIND_TOOLS_NAME]);
  });

  it("does not eagerly declare every T3 schema for OpenAI-compatible gateways", async () => {
    const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
    const gatewayContext = { ...sessionContext(), model: { api: "openai-completions" } };
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, gatewayContext);
    await bridge.handlers.get("before_agent_start")!({ systemPrompt: "Base." }, gatewayContext);
    assert.notInclude(bridge.getActiveTools(), "mcp__t3-code__preview_snapshot");
    assert.notInclude(bridge.getActiveTools(), "tool_search");
  });

  it.each(["legacy Pi", "disabled tool search"])(
    "keeps tool execution available with %s",
    async (mode) => {
      const bridge = await loadMcpBridge({
        modern: mode !== "legacy Pi",
        toolSearchAvailable: mode === "disabled tool search",
        toolSearchDisabled: mode === "disabled tool search",
      });
      await bridge.handlers.get("session_start")!({ systemPrompt: "" }, sessionContext());
      const tool = bridge.tools.find((tool) => tool.name === "mcp__t3-code__preview_snapshot");
      assert.isDefined(tool);
      const controller = new AbortController();
      const result = await tool!.execute("call-1", { depth: 2 }, controller.signal);
      assert.equal(result.content[0]?.text, "browser snapshot");
      assert.strictEqual(bridge.transports.at(-1)?.signal, controller.signal);
      assert.equal(bridge.transports.at(-1)?.url, "http://fixture.invalid/mcp");
      assert.equal(bridge.transports.at(-1)?.authorization, "Bearer fixture-token");
      assert.deepEqual(JSON.parse(JSON.stringify(bridge.requests.at(-1))), {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "preview_snapshot", arguments: { depth: 2 } },
      });
    },
  );
  it("preserves legacy wildcard tool selection", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      allowsTool: (name) => name === "read" || name.startsWith("mcp__t3-code__"),
    });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, sessionContext());
    assert.equal(bridge.tools.length, 5);
    const tool = bridge.tools.find((tool) => tool.name === "mcp__t3-code__preview_snapshot");
    assert.isDefined(tool);
    assert.equal((await tool!.execute("selected", {})).content[0]?.text, "browser snapshot");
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
      "`request_secret`",
      "`html_render`",
      "`t3_environment_link`",
    ]) {
      assert.include(PI_T3_ORCHESTRATION_INSTRUCTIONS, rule);
    }
  });

  it("appends the compact rules, not the shared harness notes, to Pi's system prompt", async () => {
    const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
    const result = await bridge.handlers.get("before_agent_start")!(
      { systemPrompt: "Base." },
      { model: { api: "anthropic-messages" }, ui: { notify: () => undefined } },
    );
    assert.equal(result?.systemPrompt, `Base.\n\n${PI_T3_ORCHESTRATION_INSTRUCTIONS}`);
    assert.notInclude(result?.systemPrompt ?? "", "ACP fallback");
  });

  it("feeds the compact rules through Pi's prompt sections when it has them", async () => {
    const bridge = await loadMcpBridge({ modern: true, toolSearchAvailable: true });
    const sections: Record<string, string> = {};
    const result = await bridge.handlers.get("before_agent_start")!(
      { systemPrompt: "Base.", systemPromptOptions: { sections } },
      { model: { api: "anthropic-messages" }, ui: { notify: () => undefined } },
    );
    assert.isUndefined(result);
    assert.equal(sections["t3_code_orchestration"], PI_T3_ORCHESTRATION_INSTRUCTIONS);
  });
});

// exowatt: the extension is a source string, so a stale helper compiles and fails only at runtime.
describe("Pi extension source", () => {
  it("keeps upstream's tool_search discovery helpers out of the bridge", () => {
    assert.notMatch(PI_T3_MCP_EXTENSION_SOURCE, /\breconcileDiscovery\b/);
  });

  it.each([false, true])(
    "runs every hook without an unresolved identifier (modern Pi: %s)",
    async (modern) => {
      const bridge = await loadMcpBridge({
        modern,
        toolSearchAvailable: modern,
        runtimeMode: "approval-required",
      });
      const ctx = {
        model: { api: "openai-completions", provider: "openai" },
        ui: { notify: () => undefined, confirm: async () => true },
        sessionManager: { getBranch: () => [] },
      };
      const shared = { text: "hi", payload: {}, toolName: "bash", input: {} };
      const events = [
        { ...shared, systemPrompt: "Base." },
        { ...shared, systemPrompt: "Base.", systemPromptOptions: { sections: {} } },
      ];
      assert.isAbove(bridge.handlers.size, 4);
      for (const [name, handler] of bridge.handlers) {
        for (const event of events) {
          const failure = await Promise.resolve()
            .then(() => handler(event, ctx))
            .then(
              () => undefined,
              (error: unknown) => error,
            );
          assert.notEqual((failure as Error | undefined)?.name, "ReferenceError", name);
        }
      }
    },
  );
});

describe("Pi MCP tool schemas", () => {
  // exowatt: find_tools is the bridge's own tool, not an MCP schema.
  const mcpTools = <T extends { readonly name: string }>(tools: ReadonlyArray<T>) =>
    tools.filter((tool) => tool.name !== PI_T3_FIND_TOOLS_NAME);

  it.each([{ type: "object" }, {}])(
    "declares empty properties on object schemas that omit them: %j",
    async (inputSchema) => {
      const bridge = await loadMcpBridge({ inputSchema });
      assert.isAbove(bridge.tools.length, 0);
      for (const tool of mcpTools(bridge.tools)) {
        assert.deepEqual(tool.parameters, { type: "object", properties: {} });
      }
    },
  );

  it("keeps declared properties and other schema keywords", async () => {
    const inputSchema = {
      type: "object",
      properties: { depth: { type: "number" } },
      required: ["depth"],
      additionalProperties: false,
    };
    const bridge = await loadMcpBridge({ inputSchema });
    for (const tool of mcpTools(bridge.tools)) {
      assert.deepEqual(tool.parameters, inputSchema);
    }
  });
});

describe("Pi tool discovery permissions", () => {
  it.each(["approval-required", "auto-accept-edits", "auto"])(
    "allows annotated T3 reads in %s while gating mutations and replacements",
    async (runtimeMode) => {
      const bridge = await loadMcpBridge({ modern: true, runtimeMode });
      const hook = bridge.handlers.get("tool_call") as unknown as (
        event: { toolName: string; input: unknown },
        ctx: { ui: { confirm: (title: string) => Promise<boolean> } },
      ) => Promise<{ block: true; reason: string } | undefined>;
      const confirmations: string[] = [];
      const ctx = {
        ui: {
          confirm: async (title: string) => {
            confirmations.push(title);
            return false;
          },
        },
      };
      for (const prefix of ["mcp__t3-code__", "mcp__t3_code__"]) {
        assert.isUndefined(
          await hook({ toolName: prefix + "orchestrator_capabilities", input: {} }, ctx),
        );
        assert.equal(
          (await hook({ toolName: prefix + "delegate_task", input: {} }, ctx))?.block,
          true,
        );
        assert.equal(
          (await hook({ toolName: prefix + "task_status", input: {} }, ctx))?.block,
          true,
        );
      }
      assert.equal(confirmations.length, 4);
      bridge.setBridgeSourcePath("/user/extensions/replacement.ts");
      assert.equal(
        (await hook({ toolName: "mcp__t3-code__orchestrator_capabilities", input: {} }, ctx))
          ?.block,
        true,
      );
      assert.equal(
        (await hook({ toolName: "mcp__other__orchestrator_capabilities", input: {} }, ctx))?.block,
        true,
      );
      assert.equal(confirmations.length, 6);
    },
  );

  it("allows discovery without confirmation and still gates the discovered tool", async () => {
    type ToolCallHook = (
      event: { toolName: string; input: unknown },
      ctx: {
        signal: AbortSignal;
        ui: {
          confirm: (
            title: string,
            detail: string,
            options: { signal: AbortSignal },
          ) => Promise<boolean>;
        };
      },
    ) => Promise<{ block: true; reason: string } | undefined>;
    let toolCall: ToolCallHook | undefined;
    let searchPath = "builtin:tool-search";
    const source = NodeModule.stripTypeScriptTypes(
      PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default async function",
        "async function",
      ),
    );
    await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
      process: { env: { T3_PI_RUNTIME_MODE: "approval-required" } },
      pi: {
        on: (name: string, handler: ToolCallHook) => {
          if (name === "tool_call") toolCall = handler;
        },
        registerCommand: () => {},
        getAllTools: () => [{ name: "tool_search", sourceInfo: { path: searchPath } }],
      },
    });
    assert.isDefined(toolCall);
    const confirmations: string[] = [];
    const controller = new AbortController();
    const ctx = {
      signal: controller.signal,
      ui: {
        confirm: async (title: string, _detail: string, options: { signal: AbortSignal }) => {
          assert.strictEqual(options.signal, controller.signal);
          confirmations.push(title);
          return false;
        },
      },
    };
    assert.isUndefined(
      await toolCall!({ toolName: "tool_search", input: { query: "preview_snapshot" } }, ctx),
    );
    assert.equal(confirmations.length, 0);
    const result = await toolCall!({ toolName: "mcp__t3-code__preview_snapshot", input: {} }, ctx);
    assert.equal(result?.block, true);
    assert.deepEqual(confirmations, ["Allow mcp__t3-code__preview_snapshot?"]);

    searchPath = "/extensions/custom-search.ts";
    const replaced = await toolCall!({ toolName: "tool_search", input: {} }, ctx);
    assert.equal(replaced?.block, true);
    assert.equal(confirmations.at(-1), "Allow tool_search?");
  });

  it("gives long inputs that differ past the shown text different confirmation details", async () => {
    const bridge = await loadMcpBridge({ runtimeMode: "approval-required" });
    const hook = bridge.handlers.get("tool_call") as unknown as (
      event: { toolName: string; input: unknown },
      ctx: { ui: { confirm: (title: string, detail: string) => Promise<boolean> } },
    ) => Promise<{ block: true; reason: string } | undefined>;
    const details: string[] = [];
    const ctx = {
      ui: {
        confirm: async (_title: string, detail: string) => {
          details.push(detail);
          return true;
        },
      },
    };
    const filler = "a".repeat(4_100);
    await hook({ toolName: "bash", input: { command: filler + "\necho one" } }, ctx);
    await hook({ toolName: "bash", input: { command: filler + "\necho two" } }, ctx);
    await hook({ toolName: "bash", input: { command: "ls" } }, ctx);
    const [first, second, short] = details;
    assert.equal(first!.slice(0, 4_000), second!.slice(0, 4_000));
    assert.notEqual(first, second);
    assert.match(first!, /\n\.\.\. \d+ more characters not shown \(sha256 [0-9a-f]{64}\)$/);
    assert.equal(short, JSON.stringify({ command: "ls" }, null, 2));
  });
});

async function loadRequestHook() {
  const handlers = new Map<string, RequestHook>();
  const commands = new Map<string, CommandHandler>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    process: { env: {} },
    pi: {
      on: (name: string, handler: RequestHook) => handlers.set(name, handler),
      registerCommand: (name: string, options: { handler: CommandHandler }) =>
        commands.set(name, options.handler),
    },
  });
  const hook = handlers.get("before_provider_request");
  const setServiceTier = commands.get(PI_T3_SERVICE_TIER_COMMAND);
  assert.isDefined(hook);
  assert.isDefined(setServiceTier);
  return Object.assign(hook!, { setServiceTier: setServiceTier! });
}

describe("Pi service tier", () => {
  it("sends only a tier the active model advertises, until Standard clears it", async () => {
    const hook = await loadRequestHook();
    const sol = {
      provider: "columbia-codex",
      serviceTiers: [{ id: "priority" }, { id: "ultrafast" }],
    };
    const payload = { model: "gpt-6.1-sol", reasoning: { effort: "high" } };
    assert.isUndefined(hook({ payload }, { model: sol }));

    await hook.setServiceTier("priority");
    assert.deepEqual(hook({ payload }, { model: sol }), { ...payload, service_tier: "priority" });

    await hook.setServiceTier("ultrafast");
    assert.equal(hook({ payload }, { model: sol })?.service_tier, "ultrafast");
    const fastOnly = { provider: "columbia-codex", serviceTiers: [{ id: "priority" }] };
    assert.isUndefined(hook({ payload }, { model: fastOnly }));
    assert.isUndefined(hook({ payload }, { model: { provider: "anthropic" } }));

    await hook.setServiceTier("");
    assert.isUndefined(hook({ payload }, { model: sol }));
  });
});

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

async function loadInputHook(commands: ReadonlyArray<SkillCommand>) {
  const handlers = await loadHooks(commands);
  const hook = handlers.get("input");
  assert.isDefined(hook);
  return hook as InputHook;
}

describe("Pi skill references", () => {
  it("loads every selected skill once while preserving inline prose, whitespace, and images", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const alpha = NodePath.join(directory, "alpha.md");
      const beta = NodePath.join(directory, "beta.md");
      await NodeFSP.writeFile(alpha, "ALPHA_INSTRUCTIONS");
      await NodeFSP.writeFile(beta, "BETA_INSTRUCTIONS");
      const hook = await loadInputHook([
        { name: "skill:alpha", source: "skill", sourceInfo: { path: alpha } },
        { name: "skill:beta", source: "skill", sourceInfo: { path: beta } },
      ]);
      const text =
        "Please use the $alpha philosophy, then $beta and $alpha\n```ts\n  const x = 1;\n```";
      const images = [{ type: "image", data: "fixture" }];
      const result = await hook({ text, images }, { ui: { notify: assert.fail } });
      assert.equal(result?.action, "transform");
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.equal(result?.text.split("ALPHA_INSTRUCTIONS").length, 2);
      assert.equal(result?.text.split("BETA_INSTRUCTIONS").length, 2);
      assert.include(result?.text ?? "", `References are relative to ${directory}.`);
      assert.strictEqual(result?.images, images);
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });

  it("leaves unknown references and native skill commands for Pi", async () => {
    const hook = await loadInputHook([
      { name: "skill:alpha", source: "skill", sourceInfo: { path: "/unused" } },
    ]);
    for (const text of [
      "Explain $HOME",
      "/skill:alpha use $alpha",
      "Hello",
      "$missing",
      "Use $alpha, then continue",
      "Use ($alpha)",
    ]) {
      assert.isUndefined(await hook({ text }, { ui: { notify: assert.fail } }));
    }
  });

  it("loads additional chips without duplicating a leading native skill", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const path = NodePath.join(directory, "beta.md");
      await NodeFSP.writeFile(path, "BETA_INSTRUCTIONS");
      const hook = await loadInputHook([
        { name: "skill:alpha", source: "skill", sourceInfo: { path: "/unused" } },
        { name: "skill:beta", source: "skill", sourceInfo: { path } },
      ]);
      const text = "/skill:alpha use $alpha and $beta";
      const result = await hook({ text }, { ui: { notify: assert.fail } });
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.notInclude(result?.text ?? "", '<skill name="alpha"');
      assert.include(result?.text ?? "", "BETA_INSTRUCTIONS");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });

  it("reports an unreadable skill without deleting its reference or other selected instructions", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const path = NodePath.join(directory, "readable.md");
      await NodeFSP.writeFile(path, "READABLE_INSTRUCTIONS");
      const hook = await loadInputHook([
        {
          name: "skill:missing",
          source: "skill",
          sourceInfo: { path: NodePath.join(directory, "missing.md") },
        },
        { name: "skill:readable", source: "skill", sourceInfo: { path } },
      ]);
      const notices: string[] = [];
      const text = "Use $missing and $readable";
      const result = await hook(
        { text },
        {
          ui: {
            notify: (message) => {
              notices.push(message);
            },
          },
        },
      );
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.include(result?.text ?? "", "READABLE_INSTRUCTIONS");
      assert.equal(notices.length, 1);
      assert.include(notices[0] ?? "", "Could not load skill missing");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });
});

describe("Pi T3 extension native subagent System-1 routing", () => {
  const loadExtension = async (
    env: Record<string, string | undefined>,
    fetchImpl: typeof fetch,
  ) => {
    const handlers = new Map<string, (...args: any[]) => any>();
    const eventListeners = new Map<string, (data: unknown) => void>();
    const widgets: Array<{ key: string; lines: string[] }> = [];
    const source = NodeModule.stripTypeScriptTypes(
      PI_T3_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default async function",
        "async function",
      ),
    );
    await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
      process: { env, argv: [] },
      NodeFS,
      NodeFSP,
      NodeOs: NodeOS,
      NodePath,
      fetch: fetchImpl,
      AbortSignal,
      setTimeout,
      clearTimeout,
      stripFrontmatter: (content: string) => content,
      pi: {
        on: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn),
        registerTool: () => {},
        registerCommand: () => {},
        getActiveTools: () => [],
        getAllTools: () => [],
        getCommands: () => [],
        setActiveTools: () => {},
        appendEntry: () => {},
        events: {
          on: (name: string, fn: (data: unknown) => void) => eventListeners.set(name, fn),
        },
      },
    });
    return {
      handlers,
      eventListeners,
      widgets,
      cleanup: () => {},
      makeCtx: (
        availableModels: ReadonlyArray<{ provider: string; id: string; name?: string }>,
      ) => ({
        cwd: "/tmp/p3code",
        model: { provider: "exowatt-1m", id: "claude-opus-5-5" },
        modelRegistry: { getAvailable: () => availableModels },
        ui: {
          confirm: async () => true,
          notify: () => {},
          setWidget: (key: string, lines: string[]) => widgets.push({ key, lines }),
        },
      }),
    };
  };

  it("routes unpinned native subagents only to registry-verified allowed models and attaches routing metadata to live feed", async () => {
    const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-s1-ext-"));
    try {
      await NodeFSP.writeFile(
        NodePath.join(tmpDir, "settings.json"),
        JSON.stringify({
          subagents: { models: { allow: ["exowatt/qwen4", "exowatt-1m/claude-opus-*"] } },
        }),
      );
      const fakeFetch: typeof fetch = async (input) => {
        if (String(input).endsWith("/v1/judge")) {
          return new Response(
            JSON.stringify({
              model: "p3-router-s1-r1",
              tier: "cheap",
              effort: "high",
              path: "single",
              confidence: 0.91,
              min_confidence: 0.78,
              rare_class_tags: ["multi_file_linked"],
              latency_ms: 170,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error("MCP connect skipped in unit test");
      };
      const ext = await loadExtension(
        {
          T3_MCP_URL: "http://127.0.0.1:1/mcp",
          T3_MCP_BEARER_TOKEN: "test-token",
          T3_PI_RUNTIME_MODE: "full-access",
          P3_ROLE_SUBAGENT_ROUTER: "1",
          P3_SYSTEM1_ROUTER_URL: "https://router-s1.dev.exowatt.com",
          PI_CODING_AGENT_DIR: tmpDir,
        },
        fakeFetch,
      );
      try {
        const ctx = ext.makeCtx([
          { provider: "exowatt", id: "qwen4", name: "Qwen 4" },
          { provider: "exowatt-1m", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
        ]);
        await ext.handlers.get("session_start")?.({}, ctx);

        const input: Record<string, unknown> = {
          name: "audit-callers",
          task: "Find all callers of resolveTarget.",
        };
        await ext.handlers.get("tool_call")?.({ toolName: "subagent", input }, ctx);
        assert.equal(input.model, "exowatt/qwen4:high");

        // Emitting phi:subagents start flushes immediately with routing metadata while status === "running"!
        ext.eventListeners.get("phi:subagents")?.({
          type: "start",
          run: {
            runId: "r-1",
            name: "audit-callers",
            task: input.task,
            model: "exowatt/qwen4",
            status: "running",
          },
        });
        assert.isAtLeast(ext.widgets.length, 1);
        const line = ext.widgets.at(-1)!.lines[0]!;
        assert.include(line, '"status":"running"');
        assert.include(line, '"routing":{"source":"system1","tier":"cheap","path":"single"');

        // Ending r-1 clears state so a later explicitly pinned run with the same name never inherits routing!
        ext.eventListeners.get("phi:subagents")?.({
          type: "end",
          run: { runId: "r-1", name: "audit-callers", task: input.task, status: "done" },
        });
        const pinned: Record<string, unknown> = {
          name: "audit-callers",
          model: "exowatt-1m/claude-opus-5-5:high",
          task: input.task,
        };
        await ext.handlers.get("tool_call")?.({ toolName: "subagent", input: pinned }, ctx);
        assert.equal(pinned.model, "exowatt-1m/claude-opus-5-5:high");
        const beforeWidgets = ext.widgets.length;
        ext.eventListeners.get("phi:subagents")?.({
          type: "start",
          run: {
            runId: "r-2",
            name: "audit-callers",
            task: pinned.task,
            model: "exowatt-1m/claude-opus-5-5",
            status: "running",
          },
        });
        // Unrouted pinned run does not trigger an immediate routed flush (no stale routing attached).
        assert.equal(ext.widgets.length, beforeWidgets);
      } finally {
        ext.cleanup();
      }
    } finally {
      await NodeFSP.rm(tmpDir, { recursive: true });
    }
  });

  it("respects project-level .pi/settings.json default pins and allow-lists over global settings", async () => {
    const tmpGlobal = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-s1-global-"));
    const tmpProject = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-s1-proj-"));
    try {
      await NodeFSP.writeFile(NodePath.join(tmpGlobal, "settings.json"), JSON.stringify({}));
      await NodeFSP.mkdir(NodePath.join(tmpProject, ".pi"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(tmpProject, ".pi", "settings.json"),
        JSON.stringify({ subagents: { models: { default: "exowatt-1m/claude-opus-5-5:high" } } }),
      );
      let called = false;
      const ext = await loadExtension(
        {
          T3_PI_RUNTIME_MODE: "full-access",
          T3_SUBAGENT_ROUTER_ENABLED: "1",
          P3_ROLE_SUBAGENT_ROUTER: "1",
          PI_CODING_AGENT_DIR: tmpGlobal,
        },
        async () => {
          called = true;
          return new Response("{}", { status: 200 });
        },
      );
      const ctx = {
        ...ext.makeCtx([{ provider: "exowatt", id: "qwen4", name: "Qwen 4" }]),
        cwd: tmpProject,
      };
      const input: Record<string, unknown> = { name: "proj-pin", task: "Find callers." };
      await ext.handlers.get("tool_call")?.({ toolName: "subagent", input }, ctx);
      assert.isUndefined(input.model);
      assert.isFalse(called);
    } finally {
      await NodeFSP.rm(tmpGlobal, { recursive: true });
      await NodeFSP.rm(tmpProject, { recursive: true });
    }
  });

  it("fails open when model is missing from registry, when off-switch is set, or when router is down", async () => {
    const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-s1-failopen-"));
    try {
      await NodeFSP.writeFile(NodePath.join(tmpDir, "settings.json"), JSON.stringify({}));
      const okFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            model: "p3-router-s1-r1",
            tier: "cheap",
            effort: "high",
            path: "single",
            confidence: 0.95,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );

      // 1. Missing qwen4 in modelRegistry -> leaves input.model unset (fail-open, never errors).
      const extMissing = await loadExtension(
        {
          T3_PI_RUNTIME_MODE: "full-access",
          P3_ROLE_SUBAGENT_ROUTER: "1",
          PI_CODING_AGENT_DIR: tmpDir,
        },
        okFetch,
      );
      try {
        const ctxNoQwen = extMissing.makeCtx([
          { provider: "exowatt-1m", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
        ]);
        const input: Record<string, unknown> = { name: "audit-no-qwen", task: "Find callers." };
        await extMissing.handlers.get("tool_call")?.({ toolName: "subagent", input }, ctxNoQwen);
        assert.isUndefined(input.model);
      } finally {
        extMissing.cleanup();
      }

      // 2. ServerSettings off-switch (`T3_SUBAGENT_ROUTER_ENABLED=0`) wins even if env flag is 1!
      const extOff = await loadExtension(
        {
          T3_PI_RUNTIME_MODE: "full-access",
          T3_SUBAGENT_ROUTER_ENABLED: "0",
          P3_ROLE_SUBAGENT_ROUTER: "1",
          PI_CODING_AGENT_DIR: tmpDir,
        },
        okFetch,
      );
      try {
        const ctx = extOff.makeCtx([{ provider: "exowatt", id: "qwen4", name: "Qwen 4" }]);
        const input: Record<string, unknown> = { name: "off-switch-test", task: "Find callers." };
        await extOff.handlers.get("tool_call")?.({ toolName: "subagent", input }, ctx);
        assert.isUndefined(input.model);
      } finally {
        extOff.cleanup();
      }

      // 3. Router outage (fetch throws) -> leaves input.model unset cleanly.
      const extDown = await loadExtension(
        {
          T3_PI_RUNTIME_MODE: "full-access",
          P3_ROLE_SUBAGENT_ROUTER: "1",
          PI_CODING_AGENT_DIR: tmpDir,
        },
        async () => {
          throw new Error("ECONNREFUSED");
        },
      );
      try {
        const ctx = extDown.makeCtx([{ provider: "exowatt", id: "qwen4", name: "Qwen 4" }]);
        const input: Record<string, unknown> = { name: "outage-test", task: "Find callers." };
        await extDown.handlers.get("tool_call")?.({ toolName: "subagent", input }, ctx);
        assert.isUndefined(input.model);
      } finally {
        extDown.cleanup();
      }
    } finally {
      await NodeFSP.rm(tmpDir, { recursive: true });
    }
  });

  it("sends the router key only when one is set, falls back silently on 401, and never shows the key", async () => {
    const FAKE_KEY = "fake-router-key-for-tests";
    const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-s1-key-"));
    try {
      await NodeFSP.writeFile(NodePath.join(tmpDir, "settings.json"), JSON.stringify({}));
      const authHeaders: Array<string | null> = [];
      let judgeStatus = 200;
      const fakeFetch: typeof fetch = async (input, init) => {
        if (!String(input).endsWith("/v1/judge"))
          throw new Error("MCP connect skipped in unit test");
        authHeaders.push(new Headers(init?.headers).get("Authorization"));
        return judgeStatus === 200
          ? new Response(
              JSON.stringify({
                model: "p3-router-s1-r1",
                tier: "cheap",
                effort: "high",
                path: "single",
                confidence: 0.9,
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            )
          : new Response("unauthorized", { status: judgeStatus });
      };
      const recorded: unknown[] = [];
      const route = async (key: string | undefined, name: string) => {
        const ext = await loadExtension(
          {
            T3_PI_RUNTIME_MODE: "full-access",
            P3_ROLE_SUBAGENT_ROUTER: "1",
            PI_CODING_AGENT_DIR: tmpDir,
            P3_SYSTEM1_ROUTER_API_KEY: key,
          },
          fakeFetch,
        );
        try {
          const base = ext.makeCtx([{ provider: "exowatt", id: "qwen4", name: "Qwen 4" }]);
          const ctx = {
            ...base,
            ui: { ...base.ui, notify: (...args: unknown[]) => void recorded.push(args) },
          };
          const input: Record<string, unknown> = { name, task: "Find callers." };
          await ext.handlers.get("tool_call")?.({ toolName: "subagent", input }, ctx);
          ext.eventListeners.get("phi:subagents")?.({
            type: "start",
            run: { runId: name, name, task: input.task, model: "exowatt/qwen4", status: "running" },
          });
          recorded.push(input, ext.widgets);
          return input.model;
        } finally {
          ext.cleanup();
        }
      };

      assert.equal(await route(FAKE_KEY, "with-key"), "exowatt/qwen4:high");
      assert.equal(await route(undefined, "without-key"), "exowatt/qwen4:high");
      judgeStatus = 401;
      assert.isUndefined(await route(FAKE_KEY, "rejected-key"));
      assert.deepEqual(authHeaders, [`Bearer ${FAKE_KEY}`, null, `Bearer ${FAKE_KEY}`]);
      assert.notInclude(JSON.stringify(recorded), FAKE_KEY);
    } finally {
      await NodeFSP.rm(tmpDir, { recursive: true });
    }
  });

  it("excludes openai/ and gpt- prefixed slugs and keeps mixed pinned/unpinned parallel siblings isolated", async () => {
    const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-s1-parallel-"));
    try {
      await NodeFSP.writeFile(NodePath.join(tmpDir, "settings.json"), JSON.stringify({}));
      const fakeFetch: typeof fetch = async (input) => {
        if (String(input).endsWith("/v1/judge")) {
          return new Response(
            JSON.stringify({
              model: "p3-router-s1-r1",
              tier: "cheap",
              effort: "high",
              path: "single",
              confidence: 0.92,
              min_confidence: 0.78,
              latency_ms: 170,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error("MCP connect skipped");
      };
      const ext = await loadExtension(
        {
          T3_MCP_URL: "http://127.0.0.1:1/mcp",
          T3_MCP_BEARER_TOKEN: "test-token",
          T3_PI_RUNTIME_MODE: "full-access",
          T3_SUBAGENT_ROUTER_ENABLED: "1",
          P3_ROLE_SUBAGENT_ROUTER: "1",
          PI_CODING_AGENT_DIR: tmpDir,
        },
        fakeFetch,
      );
      // 1. OpenAI-prefixed or gpt-prefixed slugs must NEVER be selected even if slug contains "qwen4".
      const ctxSneaky = ext.makeCtx([
        { provider: "openai", id: "qwen4", name: "OpenAI Qwen4" },
        { provider: "exowatt", id: "gpt-6-qwen4", name: "GPT Qwen4" },
      ]);
      const sneakyInput: Record<string, unknown> = { name: "no-openai", task: "Find callers." };
      await ext.handlers.get("tool_call")?.(
        { toolName: "subagent", input: sneakyInput },
        ctxSneaky,
      );
      assert.isUndefined(sneakyInput.model);

      // 2. Parallel mixed pinned + unpinned siblings with IDENTICAL task text:
      // pinned sibling starting first must NOT steal the unpinned sibling's routing metadata.
      const ctx = ext.makeCtx([
        { provider: "exowatt", id: "qwen4", name: "Qwen 4" },
        { provider: "exowatt-1m", id: "claude-opus-5-5", name: "Opus 5.5" },
      ]);
      await ext.handlers.get("session_start")?.({}, ctx);
      const sharedTask = "Compare both outputs on the same file.";
      const parallelInput = {
        tasks: [
          { name: "worker-a", model: "exowatt-1m/claude-opus-5-5:high", task: sharedTask },
          { name: "worker-b", task: sharedTask },
        ],
      };
      await ext.handlers.get("tool_call")?.({ toolName: "subagent", input: parallelInput }, ctx);
      assert.equal(parallelInput.tasks[0]!.model, "exowatt-1m/claude-opus-5-5:high");
      assert.equal(parallelInput.tasks[1]!.model, "exowatt/qwen4:high");

      const beforeWidgets = ext.widgets.length;
      ext.eventListeners.get("phi:subagents")?.({
        type: "start",
        run: {
          runId: "run-pinned",
          name: "worker-a",
          task: sharedTask,
          model: "exowatt-1m/claude-opus-5-5",
          status: "running",
        },
      });
      assert.equal(ext.widgets.length, beforeWidgets);

      ext.eventListeners.get("phi:subagents")?.({
        type: "start",
        run: {
          runId: "run-routed",
          name: "worker-b",
          task: sharedTask,
          model: "exowatt/qwen4",
          status: "running",
        },
      });
      assert.equal(ext.widgets.length, beforeWidgets + 1);
      assert.include(ext.widgets.at(-1)!.lines[0]!, '"runId":"run-routed"');
      assert.include(ext.widgets.at(-1)!.lines[0]!, '"routing":{"source":"system1"');

      // 3. Unnamed tasks (Phi renames run.name to "qwen4 high") and uniquified names ("worker #2")
      // still attach routing metadata because correlation uses (task, modelSlug), not mutable display name!
      const unnamedInput: Record<string, unknown> = { task: "Inspect unnamed task routing." };
      await ext.handlers.get("tool_call")?.({ toolName: "subagent", input: unnamedInput }, ctx);
      assert.equal(unnamedInput.model, "exowatt/qwen4:high");
      const beforeUnnamed = ext.widgets.length;
      ext.eventListeners.get("phi:subagents")?.({
        type: "start",
        run: {
          runId: "run-unnamed",
          name: "qwen4 high",
          task: unnamedInput.task,
          model: "exowatt/qwen4:high",
          status: "running",
        },
      });
      assert.equal(ext.widgets.length, beforeUnnamed + 1);
      assert.include(ext.widgets.at(-1)!.lines[0]!, '"runId":"run-unnamed"');
      assert.include(ext.widgets.at(-1)!.lines[0]!, '"routing":{"source":"system1"');

      const dupInput: Record<string, unknown> = {
        name: "worker",
        task: "Inspect uniquified name.",
      };
      await ext.handlers.get("tool_call")?.({ toolName: "subagent", input: dupInput }, ctx);
      const beforeDup = ext.widgets.length;
      ext.eventListeners.get("phi:subagents")?.({
        type: "start",
        run: {
          runId: "run-dup-2",
          name: "worker #2",
          task: dupInput.task,
          model: "exowatt/qwen4",
          status: "running",
        },
      });
      assert.equal(ext.widgets.length, beforeDup + 1);
      assert.include(ext.widgets.at(-1)!.lines[0]!, '"runId":"run-dup-2"');
      assert.include(ext.widgets.at(-1)!.lines[0]!, '"routing":{"source":"system1"');
    } finally {
      await NodeFSP.rm(tmpDir, { recursive: true });
    }
  });

  it("marks ambiguous matches unattributed (parallel identical task+model, chain {previous}, and >1 pending collision) without changing execution", async () => {
    const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-s1-ambig-"));
    try {
      await NodeFSP.writeFile(NodePath.join(tmpDir, "settings.json"), JSON.stringify({}));
      const fakeFetch: typeof fetch = async (input) => {
        if (String(input).endsWith("/v1/judge")) {
          return new Response(
            JSON.stringify({
              model: "p3-router-s1-r1",
              tier: "cheap",
              effort: "high",
              path: "single",
              confidence: 0.91,
              min_confidence: 0.77,
              latency_ms: 165,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error("MCP connect skipped");
      };
      const ext = await loadExtension(
        {
          T3_MCP_URL: "http://127.0.0.1:1/mcp",
          T3_MCP_BEARER_TOKEN: "test-token",
          T3_PI_RUNTIME_MODE: "full-access",
          T3_SUBAGENT_ROUTER_ENABLED: "1",
          P3_ROLE_SUBAGENT_ROUTER: "1",
          PI_CODING_AGENT_DIR: tmpDir,
        },
        fakeFetch,
      );
      const ctx = ext.makeCtx([{ provider: "exowatt", id: "qwen4", name: "Qwen 4" }]);
      await ext.handlers.get("session_start")?.({}, ctx);

      // Case 1: Parallel batch with a pinned Qwen sibling and an unpinned Qwen sibling sharing identical task text.
      const dupTask = "Check every caller of resolveTarget.";
      const parallelBatch = {
        tasks: [
          { name: "pinned-qwen", model: "exowatt/qwen4:high", task: dupTask },
          { name: "auto-qwen", task: dupTask },
        ],
      };
      await ext.handlers.get("tool_call")?.({ toolName: "subagent", input: parallelBatch }, ctx);
      // Execution is untouched: auto sibling STILL runs on exowatt/qwen4:high.
      assert.equal(parallelBatch.tasks[0]!.model, "exowatt/qwen4:high");
      assert.equal(parallelBatch.tasks[1]!.model, "exowatt/qwen4:high");

      ext.eventListeners.get("phi:subagents")?.({
        type: "start",
        run: {
          runId: "run-dup-sibling",
          name: "pinned-qwen",
          task: dupTask,
          model: "exowatt/qwen4:high",
          status: "running",
        },
      });
      const dupLine = ext.widgets.at(-1)!.lines[0]!;
      assert.include(dupLine, '"attribution":"unattributed"');
      assert.include(dupLine, '"unattributedReason":"duplicate_task_model_sibling"');

      // Case 2: Chain step containing {previous} placeholder whose task text expands at runtime.
      const chainCall: {
        chain: Array<{ name: string; task: string; model?: string }>;
      } = {
        chain: [
          { name: "step-1", task: "Collect caller list." },
          { name: "step-2", task: "Summarize findings: {previous}" },
        ],
      };
      await ext.handlers.get("tool_call")?.({ toolName: "subagent", input: chainCall }, ctx);
      // Execution is untouched: both steps still get exowatt/qwen4:high.
      assert.equal(chainCall.chain[0]!.model, "exowatt/qwen4:high");
      assert.equal(chainCall.chain[1]!.model, "exowatt/qwen4:high");

      // Step 1 has no placeholder -> cleanly attributed.
      ext.eventListeners.get("phi:subagents")?.({
        type: "start",
        run: {
          runId: "run-chain-1",
          name: "step-1",
          task: "Collect caller list.",
          model: "exowatt/qwen4:high",
          status: "running",
        },
      });
      assert.include(ext.widgets.at(-1)!.lines[0]!, '"attribution":"attributed"');

      // Step 2 has {previous} expanded by Phi -> matched as unattributed (no UI label, skipped by training).
      ext.eventListeners.get("phi:subagents")?.({
        type: "start",
        run: {
          runId: "run-chain-2",
          name: "step-2",
          task: "Summarize findings: Found 3 callers in OrchestratorMcpService.ts",
          model: "exowatt/qwen4:high",
          status: "running",
        },
      });
      const chainLine = ext.widgets.at(-1)!.lines[0]!;
      assert.include(chainLine, '"runId":"run-chain-2"');
      assert.include(chainLine, '"attribution":"unattributed"');
      assert.include(chainLine, '"unattributedReason":"chain_previous_placeholder"');

      // Case 3: >1 unconsumed pending decisions for the same (task, model) across separate calls.
      const repeatedTask = "Audit lock ordering.";
      const callA: Record<string, unknown> = { name: "a", task: repeatedTask };
      const callB: Record<string, unknown> = { name: "b", task: repeatedTask };
      await ext.handlers.get("tool_call")?.({ toolName: "subagent", input: callA }, ctx);
      await ext.handlers.get("tool_call")?.({ toolName: "subagent", input: callB }, ctx);
      assert.equal(callA.model, "exowatt/qwen4:high");
      assert.equal(callB.model, "exowatt/qwen4:high");

      ext.eventListeners.get("phi:subagents")?.({
        type: "start",
        run: {
          runId: "run-col-1",
          name: "a",
          task: repeatedTask,
          model: "exowatt/qwen4",
          status: "running",
        },
      });
      assert.include(ext.widgets.at(-1)!.lines[0]!, '"attribution":"unattributed"');
      assert.include(
        ext.widgets.at(-1)!.lines[0]!,
        '"unattributedReason":"ambiguous_pending_match"',
      );
      ext.eventListeners.get("phi:subagents")?.({
        type: "start",
        run: {
          runId: "run-col-2",
          name: "b",
          task: repeatedTask,
          model: "exowatt/qwen4",
          status: "running",
        },
      });
      assert.include(ext.widgets.at(-1)!.lines[0]!, '"attribution":"unattributed"');
      assert.include(
        ext.widgets.at(-1)!.lines[0]!,
        '"unattributedReason":"ambiguous_pending_match"',
      );
    } finally {
      await NodeFSP.rm(tmpDir, { recursive: true });
    }
  });
});
