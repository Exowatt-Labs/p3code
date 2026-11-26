// @effect-diagnostics nodeBuiltinImport:off - the connector tests write real harness config files.
import {
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentId,
  EXOWATT_CONNECTOR_CATALOG,
  ExowattFeadsError,
  type ExowattConnectorCatalogEntry,
  type ExowattFeadsAgentwatchSnapshot,
  type ExowattFeadsInboxSnapshot,
  type ExowattFeadsMyIssuesSnapshot,
  type ExowattFeadsStatus,
  type ExowattFeadsAckInput,
  type ExowattFeadsConfigureInput,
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
import * as Stream from "effect/Stream";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as EnvironmentAuth from "../../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../../config.ts";
import * as FeadsBridge from "../../../feads/FeadsBridge.ts";
import * as FeadsService from "../../../feads/FeadsService.ts";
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

const NOW = "2026-09-09T12:00:00.000Z";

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

const FEADS_STATUS: ExowattFeadsStatus = {
  configured: true,
  baseUrl: "https://feads.apps.exowatt.com",
  actor: "claude-code",
  defaultBoard: "ia",
  lastPollAt: NOW,
  lastError: null,
  tokenSource: "settings",
};

const AGENTWATCH: ExowattFeadsAgentwatchSnapshot = {
  available: true,
  fetchedAt: NOW,
  error: null,
  actor: "claude-code",
  data: {
    generatedAt: 1_757_419_200_000,
    stats: { activeAgents: 2, registeredAgents: 3, activeIssues: 5, sharedDiscussions: 1 },
    agents: [],
    discussions: [],
  },
};

const MY_ISSUES: ExowattFeadsMyIssuesSnapshot = {
  available: true,
  fetchedAt: NOW,
  error: null,
  actor: "claude-code",
  issues: [
    {
      id: "ia-42",
      title: "Ship the harness toolkit",
      status: "in_progress",
      issueType: "task",
      priority: 1,
      assignee: "claude-code",
      labels: ["mcp"],
      boardId: "ia",
      boardName: "Infrastructure",
      createdAt: NOW,
      updatedAt: NOW,
      closedAt: null,
      blockedBy: [],
    },
  ],
};

const INBOX: ExowattFeadsInboxSnapshot = {
  available: true,
  fetchedAt: NOW,
  error: null,
  actor: "claude-code",
  notifications: [
    {
      id: "notif-1",
      boardId: "ia",
      type: "mention",
      issueId: "ia-42",
      issueTitle: "Ship the harness toolkit",
      actor: "collin",
      snippet: "@claude-code can you take this?",
      relatedIssue: null,
      createdAt: NOW,
      readAt: null,
      handledAt: null,
      url: "#/issues?issue=ia-42",
    },
  ],
  unreadCount: 1,
};

interface HarnessOptions {
  readonly invocation?: McpInvocationScope;
  /** HOME the harness config reader sees; defaults to a path with no configs. */
  readonly home?: string;
  /** `server-runtime.json` location, so `connector_list` can find an origin. */
  readonly serverRuntimeStatePath?: string;
  readonly feadsConfigureFailure?: boolean;
}

const RECONCILE_REPORT = {
  enabled: true,
  origin: "http://127.0.0.1:3773",
  harnesses: [{ harness: "cursor" as const, action: "added" as const, detail: "Connected." }],
};

const makeHarness = Effect.fn("makeHarnessToolkitHarness")(function* (
  options: HarnessOptions = {},
) {
  const feadsCalls = yield* Ref.make<ReadonlyArray<string>>([]);
  const record = (call: string) => Ref.update(feadsCalls, (calls) => [...calls, call]);
  const configureInputs = yield* Ref.make<ReadonlyArray<ExowattFeadsConfigureInput>>([]);
  const ackInputs = yield* Ref.make<ReadonlyArray<ExowattFeadsAckInput>>([]);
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
    Layer.mock(FeadsService.FeadsService)({
      status: record("status").pipe(Effect.as(FEADS_STATUS)),
      configure: (input: ExowattFeadsConfigureInput) =>
        record("configure").pipe(
          Effect.andThen(Ref.update(configureInputs, (inputs) => [...inputs, input])),
          Effect.andThen(
            options.feadsConfigureFailure
              ? Effect.fail(
                  new ExowattFeadsError({ operation: "configure", reason: "token was refused" }),
                )
              : Effect.succeed(FEADS_STATUS),
          ),
        ),
      clear: () =>
        record("clear").pipe(
          Effect.as({
            ...FEADS_STATUS,
            configured: false,
            actor: null,
            defaultBoard: null,
            tokenSource: "none" as const,
          }),
        ),
      test: () => record("test").pipe(Effect.as({ ok: true, actor: "claude-code", error: null })),
    }),
    Layer.mock(FeadsBridge.FeadsBridge)({
      subscribeAgentwatch: record("agentwatch").pipe(
        Effect.as({ latest: AGENTWATCH, changes: Stream.never }),
      ),
      subscribeMyIssues: record("myIssues").pipe(
        Effect.as({ latest: MY_ISSUES, changes: Stream.never }),
      ),
      subscribeInbox: record("inbox").pipe(Effect.as({ latest: INBOX, changes: Stream.never })),
      ackNotifications: (input) =>
        record("ack").pipe(
          Effect.andThen(Ref.update(ackInputs, (inputs) => [...inputs, input])),
          Effect.as({ ok: true, count: input.ids?.length ?? null }),
        ),
    }),
    Layer.mock(ExowattConnectorAutoConnect.ExowattConnectorAutoConnect)({
      reconcileNow: record("reconcile").pipe(Effect.as(RECONCILE_REPORT)),
    }),
    NodeServices.layer,
  );

  return { ackInputs, configureInputs, feadsCalls, issuedLabels, layer };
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

  it.effect("refuses to reconfigure feads without the capability, without calling it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: previewOnlySession() });
      const error = yield* harnessHandlers
        .feads_configure({ token: "fdsa_secret" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error.tool, "feads_configure");
      assert.deepStrictEqual(yield* Ref.get(harness.feadsCalls), []);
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

describe("feads handlers", () => {
  it.effect("reports the status the server already holds", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const status = yield* harnessHandlers.feads_status({}).pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(status, FEADS_STATUS);
    }).pipe(Effect.scoped),
  );

  it.effect("passes a configure input through and returns the new status", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const status = yield* harnessHandlers
        .feads_configure({ token: "fdsa_secret", defaultBoard: "ia" })
        .pipe(Effect.provide(harness.layer));
      assert.strictEqual(status.configured, true);
      assert.deepStrictEqual(yield* Ref.get(harness.configureInputs), [
        { token: "fdsa_secret", defaultBoard: "ia" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("reports a configure refusal as a harness tool error", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ feadsConfigureFailure: true });
      const error = yield* harnessHandlers
        .feads_configure({ token: "fdsa_secret" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.strictEqual(error.tool, "feads_configure");
      assert.strictEqual(error.detail, "token was refused");
    }).pipe(Effect.scoped),
  );

  it.effect("clears the stored configuration", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const status = yield* harnessHandlers.feads_clear({}).pipe(Effect.provide(harness.layer));
      assert.strictEqual(status.configured, false);
      assert.strictEqual(status.tokenSource, "none");
    }).pipe(Effect.scoped),
  );

  it.effect("checks the credential", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harnessHandlers.feads_test({}).pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(result, { ok: true, actor: "claude-code", error: null });
    }).pipe(Effect.scoped),
  );

  it.effect("returns the latest feed snapshots instead of streaming them", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      // `changes` is `Stream.never`: a handler that waited on it would hang.
      const agentwatch = yield* harnessHandlers
        .feads_agentwatch({})
        .pipe(Effect.provide(harness.layer));
      const myIssues = yield* harnessHandlers
        .feads_my_issues({})
        .pipe(Effect.provide(harness.layer));
      const inboxSnapshot = yield* harnessHandlers
        .feads_inbox({})
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(agentwatch, AGENTWATCH);
      assert.deepStrictEqual(myIssues, MY_ISSUES);
      assert.deepStrictEqual(inboxSnapshot, INBOX);
      assert.deepStrictEqual(yield* Ref.get(harness.feadsCalls), [
        "agentwatch",
        "myIssues",
        "inbox",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("acknowledges the notifications it was given", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harnessHandlers
        .feads_ack({ ids: ["notif-1"] })
        .pipe(Effect.provide(harness.layer));
      assert.deepStrictEqual(result, { ok: true, count: 1 });
      assert.deepStrictEqual(yield* Ref.get(harness.ackInputs), [{ ids: ["notif-1"] }]);
    }).pipe(Effect.scoped),
  );
});

describe("connector catalog join", () => {
  it("compares urls the way a harness config would", () => {
    assert.strictEqual(
      normalizeConnectorUrl("HTTPS://Feads.Apps.Exowatt.com/mcp/"),
      normalizeConnectorUrl("https://feads.apps.exowatt.com/mcp"),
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
    assert.strictEqual(
      resolveConnectorUrl(catalogEntry("feads"), null),
      "https://feads.apps.exowatt.com/mcp",
    );
  });

  it("counts a connector as configured by url or by server name", () => {
    const feads = catalogEntry("feads");
    assert.strictEqual(
      connectorConfiguredIn(
        inventory({
          servers: [
            {
              id: "a",
              name: "board",
              status: "enabled",
              sourcePath: "/home/example/.cursor/mcp.json",
              transport: "http",
              url: "https://feads.apps.exowatt.com/mcp/",
              args: [],
              envNames: [],
            },
          ],
        }),
        feads,
        feads.url,
      ),
      true,
    );
    assert.strictEqual(
      connectorConfiguredIn(
        inventory({
          servers: [
            {
              id: "b",
              name: "feads",
              status: "enabled",
              sourcePath: "/home/example/.cursor/mcp.json",
              transport: "http",
              url: "https://feads.staging.exowatt.com/mcp",
              args: [],
              envNames: [],
            },
          ],
        }),
        feads,
        feads.url,
      ),
      true,
    );
    assert.strictEqual(connectorConfiguredIn(inventory(), feads, feads.url), false);
  });

  it("only offers a token-bearing connector where the header can live", () => {
    const feads = catalogEntry("feads");
    const fluxbots = catalogEntry("fluxbots");
    const teamActivity = catalogEntry("team-activity");
    const toml = inventory({ harness: "codex", label: "Codex", supportsHttpHeaders: false });
    assert.strictEqual(connectorAvailableIn(toml, feads, feads.url), false);
    assert.strictEqual(connectorAvailableIn(toml, fluxbots, fluxbots.url), false);
    assert.strictEqual(connectorAvailableIn(toml, teamActivity, teamActivity.url), true);
    assert.strictEqual(connectorAvailableIn(inventory(), feads, feads.url), true);
    // No url means no entry worth writing, whatever the harness supports.
    assert.strictEqual(connectorAvailableIn(inventory(), catalogEntry("p3"), null), false);
    assert.strictEqual(
      connectorAvailableIn(inventory({ supportsAdd: false }), feads, feads.url),
      false,
    );
  });

  it("writes the bearer token as an Authorization header, and no header without one", () => {
    const feads = catalogEntry("feads");
    assert.deepStrictEqual(
      connectorAddPayload({
        entry: feads,
        harness: "cursor",
        url: "https://feads.apps.exowatt.com/mcp",
        token: " fdsa_secret ",
      }),
      {
        harness: "cursor",
        name: "feads",
        transport: "http",
        url: "https://feads.apps.exowatt.com/mcp",
        args: [],
        env: [],
        headers: [{ name: "Authorization", value: "Bearer fdsa_secret" }],
      },
    );
    assert.strictEqual(
      "headers" in
        connectorAddPayload({
          entry: catalogEntry("team-activity"),
          harness: "cursor",
          url: "https://team-activity.mcp.exowatt.com/mcp",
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
      yield* writeCursorConfig(
        home,
        '{"mcpServers":{"feads":{"url":"https://feads.apps.exowatt.com/mcp"}}}\n',
      );
      const harness = yield* makeHarness({ home });
      const result = yield* harnessHandlers.connector_list({}).pipe(Effect.provide(harness.layer));

      const feads = result.connectors.find((connector) => connector.connector === "feads");
      assert.deepStrictEqual(feads?.configuredIn, ["cursor"]);
      assert.strictEqual(feads?.needsToken, true);
      // Every harness can hold the header now, Codex and Grok included.
      assert.deepStrictEqual(feads?.availableIn, [
        "phi",
        "codex",
        "claude",
        "cursor",
        "grok",
        "opencode",
      ]);

      const fluxbots = result.connectors.find((connector) => connector.connector === "fluxbots");
      assert.deepStrictEqual(fluxbots?.configuredIn, []);
      assert.strictEqual(fluxbots?.needsToken, true);
      assert.deepStrictEqual(fluxbots?.availableIn, [
        "phi",
        "codex",
        "claude",
        "cursor",
        "grok",
        "opencode",
      ]);

      const teamActivity = result.connectors.find(
        (connector) => connector.connector === "team-activity",
      );
      assert.deepStrictEqual(teamActivity?.configuredIn, []);
      assert.deepStrictEqual(teamActivity?.availableIn, [
        "phi",
        "codex",
        "claude",
        "cursor",
        "grok",
        "opencode",
      ]);

      // No server-runtime.json in this temporary home, so P3 cannot name itself.
      const p3 = result.connectors.find((connector) => connector.connector === "p3");
      assert.strictEqual(p3?.url, null);
      assert.deepStrictEqual(p3?.availableIn, []);
    }).pipe(Effect.scoped),
  );
});

describe("connector_add", () => {
  it.effect("writes a user-token connector into a harness with the Authorization header", () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome();
      const harness = yield* makeHarness({ home });
      const result = yield* harnessHandlers
        .connector_add({ connector: "feads", harness: "cursor", token: "fdsa_secret" })
        .pipe(Effect.provide(harness.layer));

      assert.strictEqual(result.url, "https://feads.apps.exowatt.com/mcp");
      assert.strictEqual(result.tokenSessionId, null);
      const written = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(home, ".cursor", "mcp.json"), "utf8"),
      );
      assert.include(written, "Bearer fdsa_secret");
      const cursor = result.inventory.harnesses.find((candidate) => candidate.harness === "cursor");
      assert.deepStrictEqual(
        cursor?.servers.map((server) => server.name),
        ["feads"],
      );
      // P3 minted nothing: the token was the caller's.
      assert.deepStrictEqual(yield* Ref.get(harness.issuedLabels), []);
    }).pipe(Effect.scoped),
  );

  it.effect("writes FluxBots with the caller's token and no P3 token session", () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome();
      const harness = yield* makeHarness({ home });
      const result = yield* harnessHandlers
        .connector_add({ connector: "fluxbots", harness: "cursor", token: "fxb_secret" })
        .pipe(Effect.provide(harness.layer));

      assert.strictEqual(result.url, "https://fluxbots.apps.exowatt.com/mcp");
      assert.strictEqual(result.tokenSessionId, null);
      const written = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(home, ".cursor", "mcp.json"), "utf8"),
      );
      assert.include(written, "Bearer fxb_secret");
      assert.deepStrictEqual(yield* Ref.get(harness.issuedLabels), []);
    }).pipe(Effect.scoped),
  );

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

  it.effect("adds a credential-less connector to a TOML harness, header-free", () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome();
      const harness = yield* makeHarness({ home });
      const result = yield* harnessHandlers
        // A stray token on a connector that needs none must not become a header.
        .connector_add({ connector: "team-activity", harness: "codex", token: "ignored" })
        .pipe(Effect.provide(harness.layer));

      assert.strictEqual(result.url, "https://team-activity.mcp.exowatt.com/mcp");
      const written = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(home, ".codex", "config.toml"), "utf8"),
      );
      assert.include(written, "team-activity");
      assert.notInclude(written, "ignored");
    }).pipe(Effect.scoped),
  );

  it.effect("writes a token-bearing connector into Codex's TOML config", () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome();
      const harness = yield* makeHarness({ home });
      const result = yield* harnessHandlers
        .connector_add({ connector: "feads", harness: "codex", token: "fdsa_secret" })
        .pipe(Effect.provide(harness.layer));

      assert.strictEqual(result.harness, "codex");
      // A user-token connector costs P3 nothing to mint.
      assert.deepStrictEqual(yield* Ref.get(harness.issuedLabels), []);
      const written = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(home, ".codex", "config.toml"), "utf8"),
      );
      assert.include(written, "[mcp_servers.feads]");
      assert.include(written, 'http_headers = { "Authorization" = "Bearer fdsa_secret" }');
    }).pipe(Effect.scoped),
  );

  it.effect("hands connector_reconcile straight to the reconciler", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({});
      const report = yield* harnessHandlers
        .connector_reconcile({})
        .pipe(Effect.provide(harness.layer));

      assert.deepStrictEqual(report, RECONCILE_REPORT);
      assert.include(yield* Ref.get(harness.feadsCalls), "reconcile");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses connector_reconcile without the capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ invocation: previewOnlySession() });
      const error = yield* harnessHandlers
        .connector_reconcile({})
        .pipe(Effect.flip, Effect.provide(harness.layer));

      assert.strictEqual(error.tool, "connector_reconcile");
      assert.deepStrictEqual(yield* Ref.get(harness.feadsCalls), []);
    }).pipe(Effect.scoped),
  );

  it.effect("asks for the token a user-token connector needs", () =>
    Effect.gen(function* () {
      const home = yield* temporaryHome();
      const harness = yield* makeHarness({ home });
      const error = yield* harnessHandlers
        .connector_add({ connector: "feads", harness: "cursor" })
        .pipe(Effect.flip, Effect.provide(harness.layer));
      assert.include(error.detail, "needs a token of its own");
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
