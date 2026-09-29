import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpServer } from "effect/unstable/http";
import * as NetAddress from "effect/unstable/net/NetAddress";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";

const environmentId = EnvironmentId.make("environment-1");
const makeFakeHttpServer = (hostname: string, port = 43123) =>
  HttpServer.HttpServer.of({
    address: NetAddress.inetAddressFromIpStringUnsafe(hostname, port),
    serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
  });
const fakeHttpServer = makeFakeHttpServer("127.0.0.1");
const fakeEnvironment = ServerEnvironment.ServerEnvironment.of({
  getEnvironmentId: Effect.succeed(environmentId),
  getDescriptor: Effect.die("unused"),
});

const makeRegistry = (now: () => number, httpServer = fakeHttpServer) =>
  McpSessionRegistry.__testing
    .make({
      now,
      livenessWindowMs: 100,
    })
    .pipe(
      Effect.provideService(HttpServer.HttpServer, httpServer),
      Effect.provideService(ServerEnvironment.ServerEnvironment, fakeEnvironment),
      Effect.provide(NodeServices.layer),
    );

it.effect("stores only a token hash, resolves the bearer token, and revokes by thread", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-1");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    expect(issued.config.endpoint).toBe("http://127.0.0.1:43123/mcp");
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    expect(token.length).toBeGreaterThan(20);

    const resolved = yield* registry.resolve(token);
    expect(resolved?.threadId).toBe(threadId);
    expect(resolved?.capabilities).toEqual(
      new Set(["preview", "orchestration", "worktree", "pull-requests"]),
    );

    yield* registry.revokeThread(threadId);
    expect(yield* registry.resolve(token)).toBeUndefined();

    timestamp += 2_000;
  }),
);

it.effect("atomically replaces a thread credential and never revives its old token", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-reissue");
    const first = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    const firstToken = first.config.authorizationHeader.replace(/^Bearer\s+/, "");
    const replacement = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("phi"),
      capabilities: new Set(["device"]),
    });
    const replacementToken = replacement.config.authorizationHeader.replace(/^Bearer\s+/, "");

    expect(yield* registry.resolve(firstToken)).toBeUndefined();
    timestamp += 101;
    expect(yield* registry.resolve(firstToken)).toBeUndefined();
    yield* registry.touch(threadId);
    expect(yield* registry.resolve(firstToken)).toBeUndefined();
    expect((yield* registry.resolve(replacementToken))?.providerInstanceId).toBe("phi");
  }),
);

it.effect("leaves exactly one resolvable token after concurrent issues for a thread", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000);
    const threadId = ThreadId.make("thread-concurrent-issues");
    const issued = yield* Effect.all(
      Array.from({ length: 32 }, (_, index) =>
        registry.issue({
          threadId,
          providerInstanceId: ProviderInstanceId.make(`provider-${index}`),
          capabilities: new Set(),
        }),
      ),
      { concurrency: "unbounded" },
    );
    const resolved = yield* Effect.all(
      issued.map((credential) =>
        registry.resolve(credential.config.authorizationHeader.replace(/^Bearer\s+/, "")),
      ),
      { concurrency: "unbounded" },
    );

    expect(resolved.filter((scope) => scope !== undefined)).toHaveLength(1);
  }),
);

it.effect("always grants pull-requests and gates browser and device access independently", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000);
    const withPreview = yield* registry.issue({
      threadId: ThreadId.make("thread-preview"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    const withoutPreview = yield* registry.issue({
      threadId: ThreadId.make("thread-no-preview"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(),
    });
    const withDevice = yield* registry.issue({
      threadId: ThreadId.make("thread-device"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["device"]),
    });
    const capabilitiesOf = (issued: typeof withPreview) =>
      registry
        .resolve(issued.config.authorizationHeader.replace(/^Bearer\s+/, ""))
        .pipe(Effect.map((scope) => [...(scope?.capabilities ?? [])].sort()));

    expect(yield* capabilitiesOf(withPreview)).toEqual([
      "orchestration",
      "preview",
      "pull-requests",
      "worktree",
    ]);
    expect(yield* capabilitiesOf(withoutPreview)).toEqual([
      "orchestration",
      "pull-requests",
      "worktree",
    ]);
    expect(yield* capabilitiesOf(withDevice)).toEqual([
      "device",
      "orchestration",
      "pull-requests",
      "worktree",
    ]);
  }),
);

// Exowatt: command-center is an explicit capability on top of the
// pull-requests grant every session gets; there is no role marker.
it.effect("grants command-center when a session asks for it", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000);
    const relay = yield* registry.issue({
      threadId: ThreadId.make("thread-relay"),
      providerInstanceId: ProviderInstanceId.make("phi"),
      capabilities: new Set(["command-center"]),
    });
    const bearer = (header: string) => header.replace(/^Bearer\s+/, "");
    const relayScope = yield* registry.resolve(bearer(relay.config.authorizationHeader));
    expect([...(relayScope?.capabilities ?? [])].sort()).toEqual([
      "command-center",
      "pull-requests",
    ]);
  }),
);

it.effect("builds MCP endpoints from the bound server host", () =>
  Effect.gen(function* () {
    const cases = [
      ["100.64.0.40", "http://100.64.0.40:43123/mcp"],
      ["0.0.0.0", "http://127.0.0.1:43123/mcp"],
      ["::", "http://127.0.0.1:43123/mcp"],
      ["::1", "http://[::1]:43123/mcp"],
      ["127.0.0.1", "http://127.0.0.1:43123/mcp"],
    ] as const;

    for (const [hostname, expectedEndpoint] of cases) {
      const registry = yield* makeRegistry(() => 1_000, makeFakeHttpServer(hostname));
      const issued = yield* registry.issue({
        threadId: ThreadId.make(`thread-${hostname}`),
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["preview"]),
      });
      expect(issued.config.endpoint).toBe(expectedEndpoint);
    }
  }),
);

it.effect("expires credentials once their session stops showing signs of life", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-2"),
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
  }),
);

it.effect("prunes abandoned records after the retention window", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* McpSessionRegistry.__testing
      .make({
        now: () => timestamp,
        livenessWindowMs: 100,
        retentionWindowMs: 1_000,
      })
      .pipe(
        Effect.provideService(HttpServer.HttpServer, fakeHttpServer),
        Effect.provideService(ServerEnvironment.ServerEnvironment, fakeEnvironment),
        Effect.provide(NodeServices.layer),
      );
    const abandoned = yield* registry.issue({
      threadId: ThreadId.make("thread-abandoned"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(),
    });
    const abandonedToken = abandoned.config.authorizationHeader.replace(/^Bearer\s+/, "");

    timestamp += 1_001;
    yield* registry.issue({
      threadId: ThreadId.make("thread-new"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(),
    });
    // If the old record were still retained, touch would revive it despite its
    // liveness timeout. The issue-time backstop must have removed it.
    yield* registry.touch(ThreadId.make("thread-abandoned"));
    expect(yield* registry.resolve(abandonedToken)).toBeUndefined();
  }),
);

it.effect("keeps a credential alive across turns that never touch an MCP tool", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-3");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

    // Well past the liveness window in total, but each turn reports in before
    // it lapses — this is the long-session case that used to lose the toolkit.
    for (let turn = 0; turn < 10; turn += 1) {
      timestamp += 99;
      yield* registry.touch(threadId);
    }

    expect((yield* registry.resolve(token))?.threadId).toBe(threadId);
  }),
);

it.effect("revives only the thread touched after its credential goes stale", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadA = ThreadId.make("thread-4a");
    const threadB = ThreadId.make("thread-4b");
    const issuedA = yield* registry.issue({
      threadId: threadA,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    const issuedB = yield* registry.issue({
      threadId: threadB,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    const tokenA = issuedA.config.authorizationHeader.replace(/^Bearer\s+/, "");
    const tokenB = issuedB.config.authorizationHeader.replace(/^Bearer\s+/, "");

    timestamp += 101;
    // Traffic from an unrelated thread must not delete the stale records.
    yield* registry.touch(ThreadId.make("thread-unrelated"));
    expect(yield* registry.resolve(tokenA)).toBeUndefined();

    yield* registry.touch(threadA);
    expect((yield* registry.resolve(tokenA))?.threadId).toBe(threadA);
    expect(yield* registry.resolve(tokenB)).toBeUndefined();

    // The other stale record was retained and can still be revived by its own
    // routed provider turn.
    yield* registry.touch(threadB);
    expect((yield* registry.resolve(tokenB))?.threadId).toBe(threadB);
  }),
);
