// @effect-diagnostics nodeBuiltinImport:off - fixtures exercise the real filesystem parser boundary.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  applyCodexPluginEnabled,
  applyDisabledNames,
  addMcpServerToContents,
  codexPluginAssets,
  disabledNames,
  parseJsonMcpConfig,
  parseOpenCodeMcpConfig,
  parsePhiMcpStatusOutput,
  parseTomlMcpConfig,
  formatSupportsHttpHeaders,
  getHarnessMcpRuntimeStatus,
  listHarnessMcpConfigs,
  resolveHarnessLocations,
  toggleHarnessMcpServer,
  toggleMcpServerInContents,
} from "./exowattHarnessConfig.ts";
import * as HarnessLaunchEnvironment from "./provider/HarnessLaunchEnvironment.ts";

/** `ExowattHarnessConfigError` carries its wording in `reason`, not `message`. */
const addFailureReason = (run: () => string): string => {
  try {
    run();
  } catch (cause) {
    return (cause as { readonly reason?: string }).reason ?? String(cause);
  }
  throw new Error("expected addMcpServerToContents to reject");
};

const fixture = (name: string) =>
  NodeFSP.readFile(
    NodeURL.fileURLToPath(new URL(`./test-fixtures/exowatt-harness/${name}`, import.meta.url)),
    "utf8",
  );

const harnessProcessLayer = Layer.mergeAll(
  NodeServices.layer,
  HarnessLaunchEnvironment.layerTest(undefined),
);

describe("Exowatt harness MCP config", () => {
  it("resolves all provider-registry harness paths", () => {
    const locations = resolveHarnessLocations("/Users/example", {
      CODEX_HOME: "/config/codex",
      CLAUDE_CONFIG_DIR: "/config/claude",
      GROK_HOME: "/config/grok",
      XDG_CONFIG_HOME: "/config",
    });

    expect(Object.keys(locations)).toEqual([
      "phi",
      "codex",
      "claude",
      "cursor",
      "grok",
      "opencode",
    ]);
    expect(locations.phi.configPath).toBe("/Users/example/.pi/agent/mcp.json");
    expect(locations.phi.supportsToggle).toBe(true);
    expect(
      resolveHarnessLocations("/Users/example", {
        PHI_MCP_CONFIG: "/config/phi/custom-mcp.json",
      }).phi.configPath,
    ).toBe("/config/phi/custom-mcp.json");
    expect(locations.codex.configPath).toBe("/config/codex/config.toml");
    expect(locations.claude.configPath).toBe("/config/claude/.claude.json");
    expect(locations.cursor.configPath).toBe("/Users/example/.cursor/mcp.json");
    expect(locations.grok.configPath).toBe("/config/grok/config.toml");
    expect(locations.opencode.configPath).toBe("/config/opencode/opencode.json");
  });

  it.effect("inventories Phi from the captured PHI_MCP_CONFIG path", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "p3-phi-custom-config-")),
      );
      const customPath = NodePath.join(directory, "custom-mcp.json");
      yield* Effect.acquireRelease(
        Effect.promise(() =>
          NodeFSP.writeFile(
            customPath,
            '{"mcpServers":{"alternate":{"command":"alternate-mcp"}}}\n',
            { mode: 0o600 },
          ),
        ),
        () => Effect.promise(() => NodeFSP.rm(directory, { force: true, recursive: true })),
      );

      const inventory = yield* listHarnessMcpConfigs().pipe(
        Effect.provide(
          HarnessLaunchEnvironment.layerTest({ HOME: directory, PHI_MCP_CONFIG: customPath }),
        ),
      );
      const phi = inventory.harnesses.find((harness) => harness.harness === "phi");
      expect(phi?.sourcePaths).toEqual([customPath]);
      expect(phi?.servers.map((server) => server.name)).toEqual(["alternate"]);
    }).pipe(Effect.scoped),
  );

  it("maps Phi MCP runtime status without conflating it with config status", () => {
    expect(
      parsePhiMcpStatusOutput(
        JSON.stringify({
          schema: 1,
          servers: [
            {
              name: "atlassian",
              transport: "http",
              enabled: true,
              authMode: "oauth",
              credential: "valid",
              expiresAt: "2026-09-05T04:19:24.738Z",
              needsLogin: false,
              loginInProgress: false,
            },
          ],
        }),
      ),
    ).toEqual({
      available: true,
      supportsEnablement: false,
      servers: [
        {
          name: "atlassian",
          transport: "http",
          enabled: true,
          authMode: "oauth",
          credential: "valid",
          expiresAt: "2026-09-05T04:19:24.738Z",
          needsLogin: false,
          loginInProgress: false,
        },
      ],
    });
  });

  it("passes through phi's load-time config error and missing env names", () => {
    const row = {
      name: "slack",
      transport: "http",
      enabled: true,
      authMode: "static",
      credential: "n/a",
      needsLogin: false,
      loginInProgress: false,
      configError:
        "slack.headers.Authorization references $SLACK_USER_TOKEN, which is not set in the environment.",
      missingEnv: ["SLACK_USER_TOKEN"],
    };
    expect(
      parsePhiMcpStatusOutput(
        JSON.stringify({ schema: 1, capabilities: { enablement: true }, servers: [row] }),
      ),
    ).toEqual({
      available: true,
      supportsEnablement: true,
      servers: [row],
    });
  });

  it.each(["not json", '{"error":"Unknown command: mcp"}', '{"schema":2,"servers":[]}'])(
    "degrades unsupported or malformed Phi MCP status output to unavailable: %s",
    (output) => {
      expect(parsePhiMcpStatusOutput(output)).toEqual({
        available: false,
        supportsEnablement: false,
        servers: [],
      });
    },
  );

  it.effect("returns no runtime status for non-Phi harnesses", () =>
    Effect.gen(function* () {
      expect(yield* getHarnessMcpRuntimeStatus({ harness: "codex" }, "/does/not/exist")).toEqual({
        available: false,
        supportsEnablement: false,
        servers: [],
      });
    }).pipe(Effect.provide(harnessProcessLayer)),
  );

  it.effect("degrades a missing Phi binary to unavailable", () =>
    Effect.gen(function* () {
      expect(yield* getHarnessMcpRuntimeStatus({ harness: "phi" }, "/does/not/exist/phi")).toEqual({
        available: false,
        supportsEnablement: false,
        servers: [],
      });
    }).pipe(Effect.provide(harnessProcessLayer)),
  );

  it.effect("launches Phi MCP commands with the captured login environment", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "phi-login-env-")),
      );
      const fakePhi = NodePath.join(directory, "phi");
      yield* Effect.acquireRelease(
        Effect.promise(() =>
          NodeFSP.writeFile(
            fakePhi,
            [
              "#!/bin/sh",
              '[ "$P3_TEST_LOGIN_ENV_MARKER" = "from-login" ] || exit 7',
              'printf \'%s\\n\' \'{"schema":1,"capabilities":{"enablement":true},"servers":[]}\'',
              "",
            ].join("\n"),
            { mode: 0o755 },
          ),
        ),
        () => Effect.promise(() => NodeFSP.rm(directory, { force: true, recursive: true })),
      );

      expect(yield* getHarnessMcpRuntimeStatus({ harness: "phi" }, fakePhi)).toEqual({
        available: true,
        supportsEnablement: true,
        servers: [],
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          HarnessLaunchEnvironment.layerTest({ P3_TEST_LOGIN_ENV_MARKER: "from-login" }),
        ),
      ),
    ),
  );

  it.effect("delegates Phi enablement to the supported CLI with the login environment", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "phi-toggle-command-")),
      );
      const fakePhi = NodePath.join(directory, "phi");
      const argsPath = NodePath.join(directory, "args.txt");
      yield* Effect.acquireRelease(
        Effect.promise(() =>
          NodeFSP.writeFile(
            fakePhi,
            [
              "#!/bin/sh",
              '[ "$P3_TEST_LOGIN_ENV_MARKER" = "from-login" ] || exit 7',
              `printf "%s\\n" "$*" > "${argsPath}"`,
              'printf \'%s\\n\' \'{"schema":1,"server":"demo","enabled":false}\'',
              "",
            ].join("\n"),
            { mode: 0o755 },
          ),
        ),
        () => Effect.promise(() => NodeFSP.rm(directory, { force: true, recursive: true })),
      );

      const result = yield* toggleHarnessMcpServer(
        { harness: "phi", name: "demo", enabled: false },
        fakePhi,
      );
      expect(result).toEqual({
        harness: "phi",
        name: "demo",
        enabled: false,
        inventory: null,
      });
      expect(yield* Effect.promise(() => NodeFSP.readFile(argsPath, "utf8"))).toBe(
        "mcp disable demo --json\n",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          HarnessLaunchEnvironment.layerTest({ P3_TEST_LOGIN_ENV_MARKER: "from-login" }),
        ),
      ),
    ),
  );

  it.effect("rejects direct toggle RPCs for harnesses without a stable toggle contract", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        toggleHarnessMcpServer({ harness: "claude", name: "demo", enabled: false }),
      );
      expect(failure.reason).toContain("does not expose a stable MCP enable/disable setting");
    }).pipe(Effect.provide(harnessProcessLayer)),
  );

  // Regression: interrupting the scope only sends SIGTERM, so without a force-kill grace
  // a phi that traps it keeps the RPC pending for as long as the child chooses to live —
  // the 10s status / 10min login timeouts become unenforceable. The fake binary below
  // ignores SIGTERM and outlives the status timeout, so this fails if the grace is dropped.
  // it.live, not it.effect: the TestClock in it.effect never advances real time, so the
  // production 10s timeout would never fire and the test would just hang.
  it.live(
    "bounds the status timeout even when Phi ignores SIGTERM",
    () =>
      Effect.gen(function* () {
        const directory = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "phi-stubborn-")),
        );
        const fakePhi = NodePath.join(directory, "phi");
        yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFSP.writeFile(fakePhi, `#!/bin/sh\ntrap '' TERM\nsleep 60\n`, { mode: 0o755 }),
          ),
          () => Effect.promise(() => NodeFSP.rm(directory, { force: true, recursive: true })),
        );

        const startedAt = performance.now();
        const result = yield* getHarnessMcpRuntimeStatus({ harness: "phi" }, fakePhi);
        const elapsedMs = performance.now() - startedAt;

        expect(result).toEqual({
          available: false,
          supportsEnablement: false,
          servers: [],
        });
        // Status timeout is 10s; allow the force-kill grace plus scheduling slack, while
        // still failing well before the child's own 60s lifetime.
        expect(elapsedMs).toBeLessThan(20_000);
      }).pipe(Effect.scoped, Effect.provide(harnessProcessLayer)),
    { timeout: 40_000 },
  );

  it.each([
    ["phi-mcp.json", "Phi", "json"],
    ["claude-mcp.json", "Claude Code", "json"],
    ["cursor-mcp.json", "Cursor Agent", "json"],
  ])("parses the %s fixture for %s", async (fileName, _label, _kind) => {
    const raw = await fixture(fileName);
    const parsed = parseJsonMcpConfig(raw, `/fixtures/${fileName}`);

    expect(parsed.warnings).toEqual([]);
    expect(parsed.servers).toHaveLength(1);
    expect(parsed.servers[0]?.sourcePath).toBe(`/fixtures/${fileName}`);
  });

  it.each([
    ["codex-config.toml", "Codex", 2],
    ["grok-config.toml", "Grok", 2],
  ])("parses the %s fixture for %s", async (fileName, _label, expectedCount) => {
    const parsed = parseTomlMcpConfig(await fixture(fileName), `/fixtures/${fileName}`);

    expect(parsed.warnings).toEqual([]);
    expect(parsed.servers).toHaveLength(expectedCount);
  });

  it("parses the OpenCode JSONC fixture without exposing environment values", async () => {
    const parsed = parseOpenCodeMcpConfig(
      await fixture("opencode.jsonc"),
      "/fixtures/opencode.jsonc",
    );

    expect(parsed.warnings).toEqual([]);
    expect(parsed.servers).toHaveLength(2);
    expect(parsed.servers[0]).toMatchObject({
      name: "docs",
      command: "npx",
      args: ["-y", "@example/docs"],
      envNames: ["DOCS_TOKEN"],
      status: "enabled",
    });
    expect(JSON.stringify(parsed)).not.toContain("${DOCS_TOKEN}");
    expect(parsed.servers[1]).toMatchObject({ name: "linear", status: "disabled" });
  });

  it("writes a valid JSON MCP server while preserving neighboring keys", async () => {
    const raw = await fixture("phi-mcp.json");
    const next = addMcpServerToContents("json-mcpServers", raw, {
      harness: "phi",
      name: "linear",
      transport: "http",
      url: "https://mcp.linear.example",
      args: [],
      env: [],
    });
    const parsed = parseJsonMcpConfig(next, "/tmp/mcp.json");

    expect(parsed.servers.map((server) => server.name)).toEqual(["docs", "linear"]);
    expect(JSON.parse(next).imports).toEqual(["cursor"]);
  });

  it("writes and toggles a valid TOML MCP server without replacing existing settings", async () => {
    const raw = await fixture("codex-config.toml");
    const added = addMcpServerToContents("toml-mcp-servers", raw, {
      harness: "codex",
      name: "search",
      transport: "stdio",
      command: "uvx",
      args: ["example-server"],
      env: [{ name: "API_KEY", value: "${API_KEY}" }],
    });
    const toggled = toggleMcpServerInContents("toml-mcp-servers", added, "search", false);
    const parsed = parseTomlMcpConfig(toggled, "/tmp/config.toml");

    expect(toggled).toContain('model = "gpt-5"');
    expect(parsed.servers.find((server) => server.name === "search")).toMatchObject({
      status: "disabled",
      command: "uvx",
      envNames: ["API_KEY"],
    });
  });

  it("writes and toggles an OpenCode MCP server in JSONC", async () => {
    const raw = await fixture("opencode.jsonc");
    const added = addMcpServerToContents("opencode-json", raw, {
      harness: "opencode",
      name: "search",
      transport: "stdio",
      command: "uvx",
      args: ["example-server"],
      env: [],
    });
    const toggled = toggleMcpServerInContents("opencode-json", added, "search", false);
    const parsed = parseOpenCodeMcpConfig(toggled, "/tmp/opencode.jsonc");

    expect(parsed.servers.find((server) => server.name === "search")).toMatchObject({
      status: "disabled",
      command: "uvx",
      args: ["example-server"],
    });
  });

  it("parses and toggles Codex plugin tables", async () => {
    const raw = await fixture("codex-config.toml");
    expect(codexPluginAssets(raw, "/tmp/config.toml")).toEqual([
      expect.objectContaining({ name: "documents@example", status: "enabled" }),
      expect.objectContaining({ name: "legacy@example", status: "disabled" }),
    ]);

    const toggled = applyCodexPluginEnabled(raw, "documents@example", false);
    expect(codexPluginAssets(toggled, "/tmp/config.toml")[0]).toMatchObject({
      name: "documents@example",
      status: "disabled",
    });
  });

  it("writes an HTTP MCP server with its bearer header and an explicit transport", async () => {
    const raw = await fixture("phi-mcp.json");
    const next = addMcpServerToContents("json-mcpServers", raw, {
      harness: "phi",
      name: "feads",
      transport: "http",
      url: "https://feads.apps.exowatt.com/mcp",
      args: [],
      env: [],
      headers: [{ name: "Authorization", value: "Bearer fdsa_example" }],
    });

    expect(JSON.parse(next).mcpServers.feads).toEqual({
      type: "http",
      url: "https://feads.apps.exowatt.com/mcp",
      headers: { Authorization: "Bearer fdsa_example" },
    });
    expect(JSON.parse(next).imports).toEqual(["cursor"]);
  });

  it("writes an OpenCode remote MCP server with its headers", async () => {
    const next = addMcpServerToContents("opencode-json", "{}\n", {
      harness: "opencode",
      name: "feads",
      transport: "http",
      url: "https://feads.apps.exowatt.com/mcp",
      args: [],
      env: [],
      headers: [{ name: "Authorization", value: "Bearer fdsa_example" }],
    });

    expect(JSON.parse(next).mcp.feads).toEqual({
      type: "remote",
      url: "https://feads.apps.exowatt.com/mcp",
      enabled: true,
      headers: { Authorization: "Bearer fdsa_example" },
    });
  });

  it("refuses to write a token-bearing HTTP server into a TOML harness", async () => {
    const raw = await fixture("codex-config.toml");

    expect(
      addFailureReason(() =>
        addMcpServerToContents("toml-mcp-servers", raw, {
          harness: "codex",
          name: "feads",
          transport: "http",
          url: "https://feads.apps.exowatt.com/mcp",
          args: [],
          env: [],
          headers: [{ name: "Authorization", value: "Bearer fdsa_example" }],
        }),
      ),
    ).toMatch(/cannot store HTTP headers/);
    expect(formatSupportsHttpHeaders("toml-mcp-servers")).toBe(false);
    expect(formatSupportsHttpHeaders("json-mcpServers")).toBe(true);
    expect(formatSupportsHttpHeaders("opencode-json")).toBe(true);
  });

  it("rejects an invalid HTTP header name", async () => {
    const raw = await fixture("phi-mcp.json");

    expect(
      addFailureReason(() =>
        addMcpServerToContents("json-mcpServers", raw, {
          harness: "phi",
          name: "feads",
          transport: "http",
          url: "https://feads.apps.exowatt.com/mcp",
          args: [],
          env: [],
          headers: [{ name: "Bad Header", value: "x" }],
        }),
      ),
    ).toMatch(/Invalid HTTP header name/);
  });

  it("updates Grok disabled lists without disturbing neighboring config", async () => {
    const raw = await fixture("grok-config.toml");
    expect([...disabledNames(raw, "skills")]).toEqual(["legacy-skill"]);

    const next = applyDisabledNames(raw, "skills", new Set(["review", "deploy"]));
    expect([...disabledNames(next, "skills")].sort()).toEqual(["deploy", "review"]);
    expect(next).toContain("[mcp_servers.search]");
    expect(next).toContain('disabled = ["legacy-plugin"]');
  });
});
