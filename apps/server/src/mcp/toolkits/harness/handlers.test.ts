// @effect-diagnostics nodeBuiltinImport:off - the connector tests write real harness config files.
import {
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentId,
  EXOWATT_CONNECTOR_CATALOG,
  type ExowattConnectorCatalogEntry,
  type ExowattHarnessMcpInventory,
  type HarnessToolError,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as EnvironmentAuth from "../../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../../config.ts";
import * as HarnessLaunchEnvironment from "../../../provider/HarnessLaunchEnvironment.ts";
import * as ExowattConnectorAutoConnect from "../../../exowattConnectorAutoConnect.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../McpInvocationContext.ts";
import { makeEnvironmentSessionScope } from "../../McpToolVisibility.ts";
import {
  connectorAddPayload,
  connectorAvailableIn,
  connectorConfiguredIn,
  harnessHandlers,
  normalizeConnectorUrl,
  requireP3Access,
  resolveConnectorUrl,
} from "./handlers.ts";

/** The only principal these tools accept: a human-minted `t3 agent token`. */
function environmentSession(): McpInvocationScope {
  return {
    ...makeEnvironmentSessionScope({
      environmentId: EnvironmentId.make("environment-1"),
      sessionId: AuthSessionId.make("session-agent"),
      subject: "claude-code",
      issuedAt: 0,
    }),
    capabilities: new Set(["command-center"]),
  };
}

/** An agent running inside P3; may reconfigure the harness it runs on. */
function providerSession(): McpInvocationScope {
  return {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "session-1",
    thread: {
      threadId: ThreadId.make("thread-1"),
      providerSessionId: "session-1",
      providerInstanceId: ProviderInstanceId.make("phi"),
    },
    client: undefined,
    capabilities: new Set(["command-center"]),
    issuedAt: 0,
  };
}

interface HarnessOptions {
  readonly invocation?: McpInvocationScope;
  /** HOME the harness config reader sees; defaults to a path with no configs. */
  readonly home?: string;
  /** `server-runtime.json` location, so `connector_list` can find an origin. */
  readonly serverRuntimeStatePath?: string;
}

const RECONCILE_REPORT = {
  enabled: true,
  origin: "http://127.0.0.1:3773",
  harnesses: [{ harness: "cursor" as const, action: "added" as const, detail: "Connected." }],
};

const makeHarness = Effect.fn("makeHarnessToolkitHarness")(function* (
  options: HarnessOptions = {},
) {
  const calls = yield* Ref.make<ReadonlyArray<string>>([]);
  const record = (call: string) => Ref.update(calls, (recorded) => [...recorded, call]);
  const issuedLabels = yield* Ref.make<ReadonlyArray<string>>([]);

  const layer = Layer.mergeAll(
    Layer.succeed(McpInvocationContext, options.invocation ?? environmentSession()),
    HarnessLaunchEnvironment.layerTest({
      HOME: options.home ?? NodePath.join(NodeOS.tmpdir(), "p3-harness-toolkit-absent"),
    }),
    Layer.succeed(ServerConfig.ServerConfig, {
      serverRuntimeStatePath:
        options.serverRuntimeStatePath ??
        NodePath.join(NodeOS.tmpdir(), "p3-harness-toolkit-absent", "server-runtime.json"),
    } as never),
    Layer.mock(ServerSettings.ServerSettingsService)({}),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      issueSession: (input) =>
        Ref.update(issuedLabels, (labels) => [...labels, input?.label ?? "(none)"]).pipe(
          Effect.as({
            sessionId: AuthSessionId.make("session-minted"),
            token: "p3-minted-token",
            method: "bearer-access-token" as const,
            scopes: AuthStandardClientScopes,
            subject: input?.subject ?? "coding-agent",
            client: { deviceType: "unknown" as const },
            expiresAt: DateTime.makeUnsafe("2026-10-09T12:00:00.000Z"),
          }),
        ),
    }),
    Layer.mock(ExowattConnectorAutoConnect.ExowattConnectorAutoConnect)({
      reconcileNow: record("reconcile").pipe(Effect.as(RECONCILE_REPORT)),
    }),
    NodeServices.layer,
  );

  return { calls, issuedLabels, layer };
});

/** A temporary HOME the harness config reader can be pointed at. */
const temporaryHome = Effect.fn("temporaryHome")(function* () {
  return yield* Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "p3-harness-toolkit-"))),
    (directory) => Effect.promise(() => NodeFSP.rm(directory, { force: true, recursive: true })),
  );
});

const writeCursorConfig = (home: string, contents: string) =>
  Effect.promise(async () => {
    const path = NodePath.join(home, ".cursor", "mcp.json");
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    await NodeFSP.writeFile(path, contents, "utf8");
    return path;
  });

const catalogEntry = (id: string): ExowattConnectorCatalogEntry => {
  const entry = EXOWATT_CONNECTOR_CATALOG.find((candidate) => candidate.id === id);
  if (entry === undefined) throw new Error(`no ${id} connector in the catalog`);
  return entry;
};

/** Sample hosted entries for the pure joins; the shipped catalog only has P3 itself. */
const tokenConnector: ExowattConnectorCatalogEntry = {
  ...catalogEntry("p3"),
  serverName: "board",
  title: "Board",
  url: "https://board.example.com/mcp",
  auth: {
    kind: "user-token",
    fieldLabel: "board token",
    placeholder: "tok_…",
    help: "From the board's settings.",
  },
};
const openConnector: ExowattConnectorCatalogEntry = {
  ...catalogEntry("p3"),
  serverName: "activity",
  title: "Activity",
  url: "https://activity.example.com/mcp",
  auth: { kind: "none" },
};

const inventory = (
  overrides: Partial<ExowattHarnessMcpInventory> = {},
): ExowattHarnessMcpInventory => ({
  harness: "cursor",
  label: "Cursor Agent",
  rootPath: "/home/example/.cursor",
  sourcePaths: ["/home/example/.cursor/mcp.json"],
  supportsToggle: false,
  supportsAdd: true,
  supportsHttpHeaders: true,
  servers: [],
  warnings: [],
  ...overrides,
});

/** A credential P3 minted with browser access only: no P3 tools. */
function previewOnlySession(): McpInvocationScope {
  return { ...providerSession(), capabilities: new Set(["preview"]) };
}

describe("requireP3Access", () => {
  it.effect("refuses a credential without the command-center capability", () =>
    Effect.gen(function* () {
      const error: HarnessToolError = yield* requireP3Access("harness_mcp_add").pipe(
        Effect.flip,
        Effect.provideService(McpInvocationContext, previewOnlySession()),
      );
      assert.strictEqual(error._tag, "HarnessToolError");
      assert.strictEqual(error.tool, "harness_mcp_add");
      assert.include(error.message, "command-center");
    }),
  );

  it.effect("passes an environment bearer session and an in-app session through", () =>
    Effect.gen(function* () {
      const outside = yield* requireP3Access("harness_mcp_add").pipe(
        Effect.provideService(McpInvocationContext, environmentSession()),
      );
      assert.strictEqual(outside.environmentSession?.subject, "claude-code");
      const inside = yield* requireP3Access("harness_mcp_add").pipe(
        Effect.provideService(McpInvocationContext, providerSession()),
      );
      assert.strictEqual(inside.environmentSession, undefined);
    }),
  );
});

describe("harness toolkit authorization", () => {
  it.effect("refuses to read a harness inventory without the capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: previewOnlySession() });
      const error = yield* harnessHandlers
        .harness_mcp_list({})
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error.tool, "harness_mcp_list");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses to mint a connector token without the capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: previewOnlySession() });
      const error = yield* harnessHandlers
        .connector_add({ connector: "p3", harness: "cursor" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error.tool, "connector_add");
      assert.deepStrictEqual(yield* Ref.get(harness.issuedLabels), []);
    }).pipe(Effect.scoped),
  );
});

describe("connector catalog join", () => {
  it("compares urls the way a harness config would", () => {
    assert.strictEqual(
      normalizeConnectorUrl("HTTPS://Board.Example.com/mcp/"),
      normalizeConnectorUrl("https://board.example.com/mcp"),
    );
    assert.strictEqual(normalizeConnectorUrl("  "), null);
    assert.strictEqual(normalizeConnectorUrl(undefined), null);
    // Unparseable entries still compare, so a hand-written one counts as added.
    assert.strictEqual(normalizeConnectorUrl("not a url/"), "not a url");
  });

  it("resolves this server's own connector url from an origin", () => {
    const p3 = catalogEntry("p3");
    assert.strictEqual(
      resolveConnectorUrl(p3, "http://127.0.0.1:3010/"),
      "http://127.0.0.1:3010/mcp",
    );
    assert.strictEqual(resolveConnectorUrl(p3, null), null);
    assert.strictEqual(resolveConnectorUrl(tokenConnector, null), "https://board.example.com/mcp");
  });

  it("counts a connector as configured by url or by server name", () => {
    const board = tokenConnector;
    assert.strictEqual(
      connectorConfiguredIn(
        inventory({
          servers: [
            {
              id: "a",
              name: "work",
              status: "enabled",
              sourcePath: "/home/example/.cursor/mcp.json",
              transport: "http",
              url: "https://board.example.com/mcp/",
              args: [],
              envNames: [],
            },
          ],
        }),
        board,
        board.url,
      ),
      true,
    );
    assert.strictEqual(
      connectorConfiguredIn(
        inventory({
          servers: [
            {
              id: "b",
              name: "board",
              status: "enabled",
              sourcePath: "/home/example/.cursor/mcp.json",
              transport: "http",
              url: "https://board.staging.example.com/mcp",
              args: [],
              envNames: [],
            },
          ],
        }),
        board,
        board.url,
      ),
      true,
    );
    assert.strictEqual(connectorConfiguredIn(inventory(), board, board.url), false);
  });

  it("only offers a token-bearing connector where the header can live", () => {
    const board = tokenConnector;
    const toml = inventory({ harness: "codex", label: "Codex", supportsHttpHeaders: false });
    assert.strictEqual(connectorAvailableIn(toml, board, board.url), false);
    assert.strictEqual(connectorAvailableIn(toml, openConnector, openConnector.url), true);
    assert.strictEqual(connectorAvailableIn(inventory(), board, board.url), true);
    // No url means no entry worth writing, whatever the harness supports.
    assert.strictEqual(connectorAvailableIn(inventory(), catalogEntry("p3"), null), false);
    assert.strictEqual(
      connectorAvailableIn(inventory({ supportsAdd: false }), board, board.url),
      false,
    );
  });

  it("writes the bearer token as an Authorization header, and no header without one", () => {
    assert.deepStrictEqual(
      connectorAddPayload({
        entry: tokenConnector,
        harness: "cursor",
        url: "https://board.example.com/mcp",
        token: " tok_secret ",
      }),
      {
        harness: "cursor",
        name: "board",
        transport: "http",
        url: "https://board.example.com/mcp",
        args: [],
        env: [],
        headers: [{ name: "Authorization", value: "Bearer tok_secret" }],
      },
    );
    assert.strictEqual(
      "headers" in
        connectorAddPayload({
          entry: openConnector,
          harness: "cursor",
          url: "https://activity.example.com/mcp",
          token: undefined,
        }),
      false,
    );
  });
});

describe("connector_list", () => {
  it.effect("reports which harnesses already carry each connector", () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome();
      yield* writeCursorConfig(home, '{"mcpServers":{"p3":{"url":"http://127.0.0.1:3010/mcp"}}}\n');
      const harness = yield* makeHarness({ home });
      const result = yield* harnessHandlers.connector_list({}).pipe(Effect.provide(harness.layer));

      // No server-runtime.json in this temporary home, so P3 cannot name itself;
      // the hand-written entry still counts by its server name.
      const p3 = result.connectors.find((connector) => connector.connector === "p3");
      assert.strictEqual(p3?.url, null);
      assert.strictEqual(p3?.needsToken, true);
      assert.deepStrictEqual(p3?.configuredIn, ["cursor"]);
      assert.deepStrictEqual(p3?.availableIn, []);
    }).pipe(Effect.scoped),
  );
});

describe("connector_add", () => {
  it.effect("mints an agent token for this server's own connector", () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome();
      const harness = yield* makeHarness({ home });
      const result = yield* harnessHandlers
        .connector_add({
          connector: "p3",
          harness: "cursor",
          origin: "http://127.0.0.1:3010/",
        })
        .pipe(Effect.provide(harness.layer));

      assert.strictEqual(result.url, "http://127.0.0.1:3010/mcp");
      assert.strictEqual(result.tokenSessionId, "session-minted");
      assert.strictEqual(result.tokenExpiresAt, "2026-10-09T12:00:00.000Z");
      assert.deepStrictEqual(yield* Ref.get(harness.issuedLabels), ["coding-agent"]);
      const written = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(home, ".cursor", "mcp.json"), "utf8"),
      );
      assert.include(written, "Bearer p3-minted-token");
    }).pipe(Effect.scoped),
  );

  it.effect("writes a token-bearing connector into Codex's TOML config", () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome();
      const harness = yield* makeHarness({ home });
      const result = yield* harnessHandlers
        .connector_add({ connector: "p3", harness: "codex", origin: "http://127.0.0.1:3010" })
        .pipe(Effect.provide(harness.layer));

      assert.strictEqual(result.harness, "codex");
      const written = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(home, ".codex", "config.toml"), "utf8"),
      );
      assert.include(written, "[mcp_servers.p3]");
      assert.include(written, 'http_headers = { "Authorization" = "Bearer p3-minted-token" }');
    }).pipe(Effect.scoped),
  );

  it.effect("hands connector_reconcile straight to the reconciler", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({});
      const report = yield* harnessHandlers
        .connector_reconcile({})
        .pipe(Effect.provide(harness.layer));

      assert.deepStrictEqual(report, RECONCILE_REPORT);
      assert.include(yield* Ref.get(harness.calls), "reconcile");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses connector_reconcile without the capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: previewOnlySession() });
      const error = yield* harnessHandlers
        .connector_reconcile({})
        .pipe(Effect.flip, Effect.provide(harness.layer));

      assert.strictEqual(error.tool, "connector_reconcile");
      assert.deepStrictEqual(yield* Ref.get(harness.calls), []);
    }).pipe(Effect.scoped),
  );

  it.effect("says so when it cannot work out this server's own address", () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome();
      const harness = yield* makeHarness({ home });
      const error = yield* harnessHandlers
        .connector_add({ connector: "p3", harness: "cursor" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "does not know this server's own address");
    }).pipe(Effect.scoped),
  );
});
