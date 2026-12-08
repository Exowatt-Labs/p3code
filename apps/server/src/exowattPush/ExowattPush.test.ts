// @effect-diagnostics nodeBuiltinImport:off - an ES256 key pair stands in for the .p8.
import * as NodeCrypto from "node:crypto";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type Project,
  ProviderInstanceId,
  RuntimeRequestId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { v2PullRequestThread } from "../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { runExowattMigrations } from "../persistence/ExowattMigrations.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { fakeApns, type FakeApnsRequest, TOKEN_GONE, TOKEN_OK } from "./apnsFake.testkit.ts";
import * as ExowattPush from "./ExowattPush.ts";
import * as ExowattPushStore from "./ExowattPushStore.ts";

// 2026-12-08 15:00 in New York: outside quiet hours.
const NOW = "2026-12-08T20:00:00.000Z";
const THREAD = ThreadId.make("thread-push");
const PROJECT = ProjectId.make("project-push");

const { privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const APNS_SECRETS = new Map([
  [ExowattPush.APNS_KEY_SECRET, privateKey.export({ type: "pkcs8", format: "pem" }).toString()],
  [ExowattPush.APNS_KEY_ID_SECRET, "KEY1234567"],
  [ExowattPush.APNS_TEAM_ID_SECRET, "TEAM123456"],
  [ExowattPush.APNS_BUNDLE_ID_SECRET, "com.exowatt.p3code"],
]);

const shellAt = (overrides: Partial<OrchestrationV2ThreadShell>): OrchestrationV2ThreadShell => ({
  ...v2PullRequestThread({
    id: THREAD,
    projectId: PROJECT,
    title: "Fix login",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    latestUserMessageAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
  }),
  latestRunId: RunId.make("run-1"),
  ...overrides,
});

const waitingForApproval = (requestId: string) =>
  shellAt({
    status: "waiting",
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make(requestId),
      kind: "command",
      createdAt: DateTime.makeUnsafe(NOW),
    },
  });

const makePush = (input: {
  readonly configured: boolean;
  readonly shells: Map<ThreadId, OrchestrationV2ThreadShell>;
  readonly origin?: string;
}) =>
  ExowattPush.makeWith(
    input.origin === undefined
      ? {}
      : { origins: { production: input.origin, sandbox: input.origin } },
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: (name) =>
            Effect.succeed(
              Option.fromNullishOr(input.configured ? APNS_SECRETS.get(name) : undefined).pipe(
                Option.map((value) => new TextEncoder().encode(value)),
              ),
            ),
        }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("env-push")),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (threadId) => Effect.succeed(input.shells.get(threadId) ?? null),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome({ id: PROJECT, title: "P3" } as Project),
        }),
      ),
    ),
  );

const TestLayer = ExowattPushStore.layer.pipe(
  Layer.provideMerge(Layer.effectDiscard(runExowattMigrations())),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provideMerge(NodeCryptoLayer.layer),
);

const atNow = TestClock.setTime(Date.parse(NOW));

const withFakeApns = <A, E, R>(
  body: (origin: string, received: FakeApnsRequest[]) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const received: FakeApnsRequest[] = [];
      return { received, server: await fakeApns("production", received) };
    }),
    ({ received, server }) => body(server.origin, received),
    ({ server }) => Effect.sync(server.close),
  );

const register = (push: ExowattPush.ExowattPush["Service"], deviceId: string, apnsToken: string) =>
  push.registerDevice({
    deviceId,
    label: deviceId,
    apnsToken,
    bundleId: "com.exowatt.p3code",
    apnsEnvironment: "production",
  });

describe("ExowattPush", () => {
  it.effect("without an APNs key, registers and logs but sends nothing", () =>
    Effect.gen(function* () {
      yield* atNow;
      const push = yield* makePush({ configured: false, shells: new Map() });
      assert.deepStrictEqual(yield* register(push, "phone", TOKEN_OK), {
        deviceId: "phone",
        configured: false,
      });
      const result = yield* push.notify({ title: "📦 Build ready", body: "v1.2", threadId: null });
      assert.deepStrictEqual(result, {
        action: "suppress",
        level: 4,
        reason: "APNs key not configured",
      });
      const { entries } = yield* push.log({});
      assert.deepStrictEqual(
        entries.map((entry) => [entry.type, entry.action, entry.reason]),
        [["agent_notify", "suppress", "APNs key not configured"]],
      );
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("sends to registered devices and forgets tokens APNs reports dead", () =>
    withFakeApns((origin, received) =>
      Effect.gen(function* () {
        yield* atNow;
        const push = yield* makePush({ configured: true, shells: new Map(), origin });
        yield* register(push, "phone", TOKEN_OK);
        yield* register(push, "old-phone", TOKEN_GONE);

        const result = yield* push.notify({
          title: "📦 Build ready → test it",
          body: "v1.2 is on TestFlight",
          level: 3,
          threadId: null,
        });
        assert.deepStrictEqual(result, { action: "send", level: 3, reason: "level 3: normal" });
        assert.strictEqual(received.length, 2);
        assert.include(received[0]!.headers, {
          "apns-topic": "com.exowatt.p3code",
          "apns-priority": "5",
        });

        const [entry] = (yield* push.log({})).entries;
        assert.strictEqual(entry?.delivery, "1/2 delivered; old-phone: 410 Unregistered");
        const store = yield* ExowattPushStore.ExowattPushStore;
        assert.deepStrictEqual(
          (yield* store.listDevices()).map((device) => device.deviceId),
          ["phone"],
        );
      }),
    ).pipe(Effect.provide(TestLayer)),
  );

  it.effect("pushes a thread transition once, and again when the wait changes", () =>
    withFakeApns((origin, received) =>
      Effect.gen(function* () {
        yield* atNow;
        const shells = new Map([[THREAD, waitingForApproval("request-1")]]);
        const push = yield* makePush({ configured: true, shells, origin });
        yield* register(push, "phone", TOKEN_OK);

        yield* push.evaluateThread(THREAD);
        yield* push.evaluateThread(THREAD);
        assert.strictEqual(received.length, 1);
        const payload = JSON.parse(received[0]!.body);
        assert.deepStrictEqual(payload.aps.alert, {
          title: "✋ Fix login → approve",
          body: "P3: Approval needed",
        });
        assert.strictEqual(received[0]!.headers["apns-collapse-id"], THREAD);

        // A second approval request in the same run is a new ask.
        shells.set(THREAD, waitingForApproval("request-2"));
        yield* push.evaluateThread(THREAD);
        assert.strictEqual(received.length, 2);

        // The user opens the thread; the next ask is suppressed while they look.
        shells.set(THREAD, {
          ...waitingForApproval("request-3"),
          lastVisitedAt: DateTime.makeUnsafe(NOW),
        });
        yield* push.evaluateThread(THREAD);
        assert.strictEqual(received.length, 2);
        const log = (yield* push.log({ threadId: THREAD })).entries;
        assert.deepStrictEqual(
          log.map((entry) => entry.action),
          ["suppress", "send", "send"],
        );
      }),
    ).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a Phi hand-back pushes as waiting for input with its question", () =>
    withFakeApns((origin, received) =>
      Effect.gen(function* () {
        yield* atNow;
        const handback = shellAt({
          status: "completed",
          latestRunCompletedAt: DateTime.makeUnsafe(NOW),
          latestWorkspaceState: { endState: "awaiting-human", question: "Ship it to prod?" },
        });
        const push = yield* makePush({
          configured: true,
          shells: new Map([[THREAD, handback]]),
          origin,
        });
        yield* register(push, "phone", TOKEN_OK);
        yield* push.evaluateThread(THREAD);
        const payload = JSON.parse(received[0]!.body);
        assert.deepStrictEqual(payload.aps.alert, {
          title: "🙋 Fix login → reply",
          body: "P3: Ship it to prod?",
        });
        assert.strictEqual(payload.aps.sound, "default");
      }),
    ).pipe(Effect.provide(TestLayer)),
  );

  it.effect("an old failure re-read after a restart is not news", () =>
    Effect.gen(function* () {
      yield* atNow;
      const stale = shellAt({
        status: "failed",
        latestRunCompletedAt: DateTime.makeUnsafe("2026-12-08T19:00:00.000Z"),
      });
      const push = yield* makePush({ configured: true, shells: new Map([[THREAD, stale]]) });
      yield* push.evaluateThread(THREAD);
      assert.deepStrictEqual((yield* push.log({})).entries, []);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("set_push_level moves a type and lists levels", () =>
    Effect.gen(function* () {
      yield* atNow;
      const push = yield* makePush({ configured: false, shells: new Map() });
      const listed = yield* push.levels({});
      assert.deepStrictEqual(
        listed.types.map((type) => [type.type, type.level]),
        [
          ["waiting_for_input", 4],
          ["waiting_for_approval", 4],
          ["failed", 3],
          ["completed", 2],
          ["agent_notify", 4],
        ],
      );
      const quieter = yield* push.levels({ type: "failed", change: "quieter" });
      assert.strictEqual(quieter.types.find((type) => type.type === "failed")?.level, 2);
      const muted = yield* push.levels({ thread: THREAD, change: "mute" });
      assert.deepStrictEqual(muted.overrides, [
        { scope: "thread", key: THREAD, delta: 0, muted: true },
        { scope: "type", key: "failed", delta: -1, muted: false },
      ]);
      const reset = yield* push.levels({ type: "failed", change: "reset" });
      assert.strictEqual(reset.types.find((type) => type.type === "failed")?.level, 3);
      const bad = yield* push
        .levels({ type: "failed", thread: THREAD, change: "louder" })
        .pipe(Effect.flip);
      assert.strictEqual(bad.reason, "pass exactly one of type, project or thread, with a change");
    }).pipe(Effect.provide(TestLayer)),
  );
});
