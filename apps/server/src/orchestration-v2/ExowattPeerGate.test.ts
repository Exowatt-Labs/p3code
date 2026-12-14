// exowatt: linked-environment (peer) runs are re-checked against this server's inbound gate as
// they start, are refused by name, and cannot be promoted to steer. Upstream pruned the
// ThreadStop suite these lived in; they keep its mock-free harness.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  type ExowattPeerInbound,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { makePeerMessageId } from "../exowattPeerEnvironments/PeerGate.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerWith = (exowattPeerInbound: ExowattPeerInbound) =>
  ThreadManagementService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerDatabase,
        ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
        EventStore.layer.pipe(Layer.provide(layerDatabase)),
        EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
        ProviderReplayHarness.layerWithRegistry(
          { name: "peer-gate" },
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          {
            databaseLayer: layerDatabase,
            runEffectWorker: false,
            settings: { exowattPeerInbound },
          },
        ),
      ),
    ),
    Layer.provideMerge(ServerSettings.layerTest({ exowattPeerInbound })),
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provide(NodeCrypto.layer),
  );

const pullRequest = (number: number) => ({
  host: "github.com",
  repository: "pingdotgg/t3code",
  number,
});

const createWatchingThread = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:thread-stop"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* watch(threadId, number);
  });

const watch = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${threadId}:${number}`),
      threadId,
      ...pullRequest(number),
      watching: true,
      link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
    });
  });

const send = (threadId: ThreadId, text: string, type: "start_immediately" | "queue_after_active") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type },
      createdBy: "user",
      creationSource: "web",
    });
  });

const threadState = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return {
      runs: projection.runs.map((run) => `${run.status}${run.queueHeld === true ? ":held" : ""}`),
      watched: (projection.thread.pullRequests ?? [])
        .filter((link) => link.watch !== undefined)
        .map((link) => link.number),
    };
  });

// The orchestrator does not gate sends, so these stand in for peer work queued before the gate
// dropped or the thread was raised to full-access: it is refused as the held queue drains.
it.effect.each([
  ["off", ["interrupted", "cancelled", "starting"]],
  ["auto-accept-edits", ["interrupted", "cancelled", "starting"]],
  ["full-access", ["interrupted", "starting", "queued"]],
] as const)("a held peer run is re-checked against inbound %s when it starts", ([inbound, runs]) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`thread:peer-gate:${inbound}`);
    yield* createWatchingThread(threadId, 8);
    yield* send(threadId, "active", "start_immediately");
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`peer-send:${threadId}`),
      threadId,
      messageId: makePeerMessageId(`peer-gate-${inbound}`),
      text: "from a linked environment",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "mcp",
    });
    yield* send(threadId, "local follow-up", "queue_after_active");
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make(`stop:${threadId}`),
      threadId,
    });
    assert.deepEqual((yield* threadState(threadId)).runs, [
      "interrupted",
      "queued:held",
      "queued:held",
    ]);
    yield* orchestrator.dispatch({
      type: "queue.resume",
      commandId: CommandId.make(`resume:${threadId}`),
      threadId,
    });
    assert.deepEqual((yield* threadState(threadId)).runs, [...runs]);
  }).pipe(Effect.provide(layerWith(inbound))),
);

const peerSend = (threadId: ThreadId, name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`peer-send:${threadId}:${name}`),
      threadId,
      messageId: makePeerMessageId(`${threadId}-${name}`),
      text: `from a linked environment: ${name}`,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "mcp",
    });
  });

it.effect(
  "refused peer runs drain when the active run ends, and the local run behind them starts",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("thread:peer-gate:ended");
      yield* createWatchingThread(threadId, 9);
      yield* send(threadId, "active", "start_immediately");
      yield* peerSend(threadId, "first");
      yield* peerSend(threadId, "second");
      yield* send(threadId, "local follow-up", "queue_after_active");
      const [active, , , local] = (yield* orchestrator.getThreadProjection(threadId)).runs;
      const localStarted = yield* orchestrator
        .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "run.updated" &&
              stored.event.runId === local!.id &&
              stored.event.payload.status === "starting",
          ),
          Stream.runHead,
          Effect.forkChild,
        );
      const now = yield* DateTime.now;
      yield* eventSink.write({
        commandId: CommandId.make("peer-gate-ended:completed"),
        events: [
          {
            id: EventId.make("event:peer-gate-ended:completed"),
            type: "run.updated",
            threadId,
            runId: active!.id,
            occurredAt: now,
            payload: { ...active!, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      yield* Fiber.join(localStarted);
      assert.deepEqual((yield* threadState(threadId)).runs, [
        "completed",
        "cancelled",
        "cancelled",
        "starting",
      ]);
    }).pipe(Effect.provide(layerWith("off"))),
);

it.effect("starting a refused peer run by name starts nothing in its place", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:peer-gate:explicit");
    yield* createWatchingThread(threadId, 10);
    yield* send(threadId, "active", "start_immediately");
    yield* peerSend(threadId, "named");
    yield* send(threadId, "local follow-up", "queue_after_active");
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make(`stop:${threadId}`),
      threadId,
    });
    const peer = (yield* orchestrator.getThreadProjection(threadId)).runs[1]!;
    const error = yield* orchestrator
      .dispatch({
        type: "queued-run.start",
        commandId: CommandId.make(`start:${threadId}`),
        threadId,
        runId: peer.id,
      })
      .pipe(Effect.flip);
    assert.equal(error._tag, "OrchestratorDispatchError");
    assert.include(String("cause" in error ? error.cause : ""), "peer gate refused");
    const runs = (yield* threadState(threadId)).runs;
    assert.deepEqual(runs.slice(0, 2), ["interrupted", "cancelled"]);
    assert.match(runs[2]!, /^queued/);
  }).pipe(Effect.provide(layerWith("off"))),
);

it.effect("a queued peer message cannot be promoted to steer while the gate refuses it", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:peer-gate:steer");
    yield* createWatchingThread(threadId, 11);
    yield* send(threadId, "active", "start_immediately");
    yield* peerSend(threadId, "steer");
    const [active, peer] = (yield* orchestrator.getThreadProjection(threadId)).runs;
    const error = yield* orchestrator
      .dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make(`promote:${threadId}`),
        threadId,
        queuedRunId: peer!.id,
        targetRunId: active!.id,
      })
      .pipe(Effect.flip);
    assert.equal(error._tag, "OrchestratorDispatchError");
    assert.include(String("cause" in error ? error.cause : ""), "peer gate refused");
    assert.deepEqual((yield* threadState(threadId)).runs, ["starting", "queued"]);
  }).pipe(Effect.provide(layerWith("off"))),
);
