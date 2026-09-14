import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ApprovalRequestId,
  MessageId,
  PhiSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ProviderRuntimeEvent,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as McpProviderSession from "../../mcp/McpProviderSession.ts";
import * as HarnessLaunchEnvironment from "../HarnessLaunchEnvironment.ts";
import { type PhiRpcConnection, PhiRpcError, type PhiRpcRecord } from "../phi/PhiRpc.ts";
import { makePhiAdapter } from "./PhiAdapter.ts";

const decodePhiSettings = Schema.decodeSync(PhiSettings);

function makeFakePhiConnection() {
  return Effect.gen(function* () {
    const events = yield* Queue.unbounded<PhiRpcRecord, PhiRpcError>();
    const sent: PhiRpcRecord[] = [];
    const requested: PhiRpcRecord[] = [];
    let terminated = false;
    const state = {
      model: { provider: "anthropic", id: "claude-sonnet", contextWindow: 200_000 },
      isStreaming: false,
      sessionFile: "/tmp/phi-session.jsonl",
      sessionId: "phi-session",
    };
    const connection: PhiRpcConnection = {
      events,
      send: (record) => Effect.sync(() => void sent.push(record)),
      request: (record) =>
        Effect.sync(() => {
          requested.push(record);
          return record.type === "get_messages"
            ? { messages: [] }
            : record.type === "switch_session"
              ? { cancelled: false }
              : state;
        }),
      exited: Effect.never,
      terminate: Effect.sync(() => {
        terminated = true;
      }),
    };
    return {
      connection,
      events,
      sent,
      requested,
      wasTerminated: () => terminated,
    };
  });
}

const testLayer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), {
    prefix: "p3-phi-adapter-test-",
  }),
  HarnessLaunchEnvironment.layerTest(undefined),
).pipe(Layer.provideMerge(NodeServices.layer));

describe("PhiAdapter", () => {
  it.effect("acknowledges steering only when Phi emits the matching user input", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const consumed = yield* Deferred.make<ProviderRuntimeEvent>();
      const boundary = yield* Deferred.make<void>();
      const inputs: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.gen(function* () {
          if (event.type === "input.consumed") {
            inputs.push(event);
            yield* Deferred.succeed(consumed, event);
          }
          if (event.type === "content.delta") yield* Deferred.succeed(boundary, undefined);
        }),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-queue-receipt");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "start" });
      const messageId = MessageId.make("steer-1");
      yield* adapter.sendTurn({ threadId, messageId, input: "change direction" });
      assert.deepStrictEqual(
        fake.requested.findLast((record) => record.type === "prompt"),
        {
          type: "prompt",
          streamingBehavior: "steer",
          message: "change direction",
        },
      );
      yield* Queue.offer(fake.events, { type: "queue_update", steering: [], followUp: [] });
      yield* Queue.offer(fake.events, {
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "extension input" }] },
      });
      yield* Queue.offer(fake.events, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "still working" },
      });
      yield* Deferred.await(boundary);
      assert.equal(inputs.length, 0);
      yield* Queue.offer(fake.events, {
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "change direction" }] },
      });
      const receipt = yield* Deferred.await(consumed);
      assert.equal(receipt.type, "input.consumed");
      if (receipt.type === "input.consumed") assert.equal(receipt.payload.messageId, messageId);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("shows compaction that starts before Phi begins streaming", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const promptAck = yield* Deferred.make<void>();
      const connection: PhiRpcConnection = {
        ...fake.connection,
        request: (record, timeoutMs) =>
          record.type === "prompt"
            ? Deferred.await(promptAck).pipe(Effect.as({}))
            : fake.connection.request(record, timeoutMs),
      };
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(connection),
      });
      const compactionStarted = yield* Deferred.make<ProviderRuntimeEvent>();
      const compactionCompleted = yield* Deferred.make<ProviderRuntimeEvent>();
      yield* Stream.runForEach(adapter.streamEvents, (event) => {
        if (event.type === "item.started" && event.payload.itemType === "context_compaction") {
          return Deferred.succeed(compactionStarted, event);
        }
        if (event.type === "item.completed" && event.payload.itemType === "context_compaction") {
          return Deferred.succeed(compactionCompleted, event);
        }
        return Effect.void;
      }).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-pre-stream-compaction");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      const turnFiber = yield* adapter
        .sendTurn({ threadId, input: "long follow-up" })
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;

      // sendTurn has opened the P3 turn before waiting for Phi's prompt ack;
      // compaction can therefore be rendered before agent_start/streaming.
      yield* Queue.offer(fake.events, { type: "compaction_start" });
      const started = yield* Deferred.await(compactionStarted);
      assert.ok(started.turnId);
      if (started.type === "item.started") {
        assert.equal(started.payload.title, "Compacting context");
      }

      yield* Queue.offer(fake.events, { type: "compaction_end" });
      const completed = yield* Deferred.await(compactionCompleted);
      assert.equal(completed.turnId, started.turnId);
      if (completed.type === "item.completed") {
        assert.equal(completed.payload.status, "completed");
        assert.equal(completed.payload.title, "Context compacted");
      }

      yield* Deferred.succeed(promptAck, undefined);
      const turn = yield* Fiber.join(turnFiber);
      assert.equal(turn.turnId, started.turnId);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "retains an explicit failed receipt when Phi settles without consuming an accepted input",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePhiConnection();
        const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
          runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
          makeConnection: () => Effect.succeed(fake.connection),
        });
        const failed = yield* Deferred.make<ProviderRuntimeEvent>();
        yield* Stream.runForEach(adapter.streamEvents, (event) =>
          event.type === "input.failed" ? Deferred.succeed(failed, event) : Effect.void,
        ).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        const threadId = ThreadId.make("phi-missing-receipt");
        const messageId = MessageId.make("unconfirmed");
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("phi"),
          cwd: process.cwd(),
          runtimeMode: "approval-required",
        });
        yield* adapter.sendTurn({ threadId, messageId, input: "queued prompt" });
        yield* Queue.offer(fake.events, { type: "agent_settled" });
        const receipt = yield* Deferred.await(failed);
        assert.equal(receipt.type, "input.failed");
        if (receipt.type === "input.failed") {
          assert.equal(receipt.payload.messageId, messageId);
          assert.match(receipt.payload.error, /without confirming/);
        }
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("maps native Phi streaming events into stable runtime events", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-streaming-test");
      const session = yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        modelSelection: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "default",
        },
      });
      assert.equal(session.provider, "phi");
      assert.deepStrictEqual(session.resumeCursor, {
        schemaVersion: 1,
        sessionPath: "/tmp/phi-session.jsonl",
      });

      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "message_start",
        message: { role: "assistant", content: [] },
      });
      yield* Queue.offer(fake.events, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hello" },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Hello" }] },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });

      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      assert.deepStrictEqual(
        events.map((event) => event.type),
        [
          "session.started",
          "thread.started",
          "turn.started",
          "item.started",
          "content.delta",
          "item.completed",
          "turn.completed",
        ],
      );
      assert.equal(events.find((event) => event.type === "content.delta")?.payload.delta, "Hello");
      assert.deepStrictEqual(
        fake.requested.find((record) => record.type === "prompt"),
        { type: "prompt", message: "hello" },
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("keeps an assistant message after a steer separate from the earlier response", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-steering-message-order-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });

      yield* adapter.sendTurn({ threadId, input: "start" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "message_start",
        message: { role: "assistant", content: [] },
      });
      yield* Queue.offer(fake.events, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Before steer." },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Before steer." }] },
      });

      yield* adapter.sendTurn({ threadId, input: "Please address this." });
      yield* Queue.offer(fake.events, {
        type: "message_start",
        message: { role: "assistant", content: [] },
      });
      yield* Queue.offer(fake.events, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "After steer." },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "After steer." }] },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, {
        discard: true,
      });

      assert.deepStrictEqual(
        fake.requested.filter((record) => record.type === "prompt"),
        [
          { type: "prompt", message: "start" },
          { type: "prompt", streamingBehavior: "steer", message: "Please address this." },
        ],
      );
      const assistantStarts = events.filter((event) => event.type === "item.started");
      assert.equal(assistantStarts.length, 2);
      assert.notEqual(assistantStarts[0]?.itemId, assistantStarts[1]?.itemId);
      const assistantDeltas = events.filter((event) => event.type === "content.delta");
      assert.deepStrictEqual(
        assistantDeltas.map((event) => event.itemId),
        assistantStarts.map((event) => event.itemId),
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("keeps fallback assistant updates and completion on one item", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-assistant-fallback-item-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      // Be tolerant of a malformed or replayed Phi stream that omits
      // message_start: the delta and its terminal completion must still bind
      // to the same generated runtime item.
      yield* Queue.offer(fake.events, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hello" },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Hello" }] },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      const delta = events.find((event) => event.type === "content.delta");
      const completion = events.find((event) => event.type === "item.completed");
      assert.equal(delta?.itemId, completion?.itemId);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("changes a live model without sending input and keeps the choice session-local", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const threadId = ThreadId.make("phi-live-model-selection-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      fake.requested.length = 0;
      fake.sent.length = 0;

      const session = yield* adapter.setModelSelection!({
        threadId,
        modelSelection: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "anthropic/claude-fable-5-1",
        },
      });

      // The model list is read once per session to resolve the target model's
      // own default thinking level.
      assert.deepStrictEqual(fake.requested, [
        {
          type: "set_model",
          provider: "anthropic",
          modelId: "claude-fable-5-1",
          persist: false,
        },
        { type: "get_available_models" },
      ]);
      assert.deepStrictEqual(fake.sent, []);
      assert.equal(session.model, "anthropic/claude-fable-5-1");
      assert.equal((yield* adapter.listSessions())[0]?.model, "anthropic/claude-fable-5-1");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "exowatt: defers a live model change to the next turn on a Phi without persist:false",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePhiConnection();
        const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
          runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
          makeConnection: () => Effect.succeed(fake.connection),
          supportsLiveModelSync: Effect.succeed(false),
        });
        const threadId = ThreadId.make("phi-live-model-selection-gated-test");
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("phi"),
          cwd: process.cwd(),
          runtimeMode: "approval-required",
        });
        fake.requested.length = 0;
        fake.sent.length = 0;

        const modelSelection = {
          instanceId: ProviderInstanceId.make("phi"),
          model: "anthropic/claude-fable-5-1",
        };
        const session = yield* adapter.setModelSelection!({ threadId, modelSelection });

        // No set_model went over the wire and the session still reports the model
        // Phi is actually running.
        assert.deepStrictEqual(fake.requested, []);
        assert.deepStrictEqual(fake.sent, []);
        assert.equal(session.model, "anthropic/claude-sonnet");

        // The next message carries the selection, as it did before live sync.
        // Its prompt now waits for Phi's acceptance after setting the model.
        yield* adapter.sendTurn({ threadId, input: "hello", modelSelection });
        assert.deepStrictEqual(fake.requested, [
          {
            type: "set_model",
            provider: "anthropic",
            modelId: "claude-fable-5-1",
            persist: false,
          },
          { type: "get_available_models" },
          { type: "prompt", message: "hello" },
        ]);
        assert.deepStrictEqual(fake.sent, []);
        assert.equal((yield* adapter.listSessions())[0]?.model, "anthropic/claude-fable-5-1");
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("keeps the displayed Phi model unchanged when set_model fails", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const connection: PhiRpcConnection = {
        ...fake.connection,
        request: (record, timeoutMs) =>
          record.type === "set_model"
            ? Effect.fail(new PhiRpcError({ operation: "set_model", detail: "injected failure" }))
            : fake.connection.request(record, timeoutMs),
      };
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(connection),
      });
      const threadId = ThreadId.make("phi-live-model-selection-failure-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });

      const result = yield* Effect.exit(
        adapter.setModelSelection!({
          threadId,
          modelSelection: {
            instanceId: ProviderInstanceId.make("phi"),
            model: "anthropic/claude-fable-5-1",
          },
        }),
      );

      assert(Exit.isFailure(result));
      assert.equal((yield* adapter.listSessions())[0]?.model, "anthropic/claude-sonnet");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("ignores Phi session renames instead of desynchronizing the turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-session-rename-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      // Phi 0.83 auto-names the session mid-turn and announces it over RPC.
      yield* Queue.offer(fake.events, { type: "session_info_changed", name: "P3 QA smoke" });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "P3 QA OK" }] },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });

      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      assert.deepStrictEqual(
        events.map((event) => event.type),
        ["session.started", "thread.started", "turn.started", "item.completed", "turn.completed"],
      );
      assert.equal(fake.wasTerminated(), false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("tolerates benign and unknown Phi record types without killing the session", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-unknown-events-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      // Outside a turn: extensions append entries on resume, and
      // set_thinking_level announces the effective level during startup.
      yield* Queue.offer(fake.events, {
        type: "entry_appended",
        entry: { type: "custom", customType: "plannotator" },
      });
      yield* Queue.offer(fake.events, { type: "thinking_level_changed", thinkingLevel: "high" });
      yield* Queue.offer(fake.events, { type: "some_future_event" });

      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      // During a turn: same events again, plus a novel one.
      yield* Queue.offer(fake.events, {
        type: "entry_appended",
        entry: { type: "custom", customType: "pi-web-access" },
      });
      yield* Queue.offer(fake.events, { type: "thinking_level_changed", thinkingLevel: "high" });
      yield* Queue.offer(fake.events, { type: "bash_execution_update" });
      yield* Queue.offer(fake.events, { type: "some_future_event" });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "still alive" }] },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });

      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      assert.deepStrictEqual(
        events.map((event) => event.type),
        ["session.started", "thread.started", "turn.started", "item.completed", "turn.completed"],
      );
      assert.equal(
        events.some((event) => event.type === "runtime.error" || event.type === "session.exited"),
        false,
      );
      assert.equal(fake.wasTerminated(), false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("surfaces Phi model fallback as a single runtime warning", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-fallback-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "refusal_fallback",
        category: "safety",
        from: "anthropic/claude-sonnet",
        to: "openai/gpt-5",
        rung: 1,
        chainLength: 2,
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });

      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      const warnings = events.filter((event) => event.type === "runtime.warning");
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0]?.payload.message, "Phi rerouted to openai/gpt-5");
      assert.equal(
        events.some((event) => event.type === "runtime.error" || event.type === "session.exited"),
        false,
      );
      assert.equal(fake.wasTerminated(), false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("adopts the model Phi rerouted itself to and re-asserts the user's choice", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-fallback-model-sync-test");
      const modelSelection = {
        instanceId: ProviderInstanceId.make("phi"),
        model: "exowatt/terra",
      };
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        modelSelection,
      });
      yield* adapter.sendTurn({ threadId, input: "hello", modelSelection });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "error_fallback",
        reason: "429: rate limited",
        from: "exowatt/terra",
        to: "anthropic/claude-fable-5",
        rung: 1,
        chainLength: 2,
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      // The thread reports the model Phi is really running, not the label the
      // user picked - and says so in the work log.
      assert.equal((yield* adapter.listSessions())[0]?.model, "anthropic/claude-fable-5");
      const warnings = events.filter((event) => event.type === "runtime.warning");
      assert.deepStrictEqual(
        warnings.map((event) => event.payload.message),
        ["Phi rerouted to anthropic/claude-fable-5"],
      );
      assert.deepStrictEqual(warnings[0]?.payload.detail, {
        event: "error_fallback",
        from: "exowatt/terra",
        to: "anthropic/claude-fable-5",
        reason: "429: rate limited",
      });
      const rerouted = events.find((event) => event.type === "model.rerouted");
      assert.deepStrictEqual(rerouted?.payload, {
        fromModel: "exowatt/terra",
        toModel: "anthropic/claude-fable-5",
        reason: "429: rate limited",
      });

      // The next turn re-asserts the user's model instead of trusting a cache
      // that the fallback invalidated.
      fake.requested.length = 0;
      yield* adapter.sendTurn({ threadId, input: "again", modelSelection });
      assert.deepStrictEqual(
        fake.requested.filter((record) => record.type === "set_model"),
        [{ type: "set_model", provider: "exowatt", modelId: "terra", persist: false }],
      );
      assert.equal((yield* adapter.listSessions())[0]?.model, "exowatt/terra");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("adopts the model Phi restores when its fallback ends", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-fallback-restore-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* Queue.offer(fake.events, {
        type: "error_fallback",
        reason: "500: upstream",
        from: "anthropic/claude-sonnet",
        to: "openai/gpt-5",
        rung: 1,
        chainLength: 1,
      });
      // Phi's restore only carries the model it went back to.
      yield* Queue.offer(fake.events, {
        type: "error_fallback_restored",
        to: "anthropic/claude-sonnet",
      });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      assert.equal((yield* adapter.listSessions())[0]?.model, "anthropic/claude-sonnet");
      assert.deepStrictEqual(
        events
          .filter((event) => event.type === "runtime.warning")
          .map((event) => event.payload.message),
        ["Phi rerouted to openai/gpt-5", "Phi restored anthropic/claude-sonnet after its fallback"],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("does not re-send set_model when nothing about the model changed", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const threadId = ThreadId.make("phi-model-assertion-idempotence-test");
      const modelSelection = {
        instanceId: ProviderInstanceId.make("phi"),
        model: "exowatt/terra",
      };
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        modelSelection,
      });
      yield* adapter.sendTurn({ threadId, input: "hello", modelSelection });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      // Phi's setModel appends a `model_change` entry to the session JSONL on
      // every call, so re-asserting a model Phi is already on is not free.
      fake.requested.length = 0;
      yield* adapter.sendTurn({ threadId, input: "again", modelSelection });
      assert.deepStrictEqual(
        fake.requested.filter(
          (record) => record.type === "set_model" || record.type === "set_thinking_level",
        ),
        [],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("re-asserts the selection after a reroute that ended on the same model", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const threadId = ThreadId.make("phi-model-assertion-stale-test");
      const modelSelection = {
        instanceId: ProviderInstanceId.make("phi"),
        model: "exowatt/terra",
      };
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        modelSelection,
      });
      yield* adapter.sendTurn({ threadId, input: "hello", modelSelection });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      // Phi rerouted and came back by itself: the slug P3 caches never moved,
      // but the reroute clamped the thinking level on the way (phi #44), so the
      // cache alone cannot tell that the session needs setting up again.
      yield* Queue.offer(fake.events, {
        type: "error_fallback",
        reason: "503: upstream",
        from: "exowatt/terra",
        to: "anthropic/claude-fable-5",
        thinkingLevel: "high",
        rung: 1,
        chainLength: 1,
      });
      yield* Queue.offer(fake.events, {
        type: "error_fallback_restored",
        to: "exowatt/terra",
        thinkingLevel: "medium",
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      assert.equal((yield* adapter.listSessions())[0]?.model, "exowatt/terra");
      fake.requested.length = 0;
      yield* adapter.sendTurn({ threadId, input: "again", modelSelection });
      assert.deepStrictEqual(
        fake.requested.filter((record) => record.type === "set_model"),
        [{ type: "set_model", provider: "exowatt", modelId: "terra", persist: false }],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("does not change the model underneath a turn a steer joins", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const threadId = ThreadId.make("phi-steer-model-selection-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      fake.requested.length = 0;
      // Same turn still running: the steer rides along, it does not reconfigure
      // the agent loop that is answering it.
      yield* adapter.sendTurn({
        threadId,
        input: "actually, stop",
        modelSelection: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "anthropic/claude-fable-5-1",
        },
      });
      assert.deepStrictEqual(
        fake.requested.filter(
          (record) => record.type === "set_model" || record.type === "set_thinking_level",
        ),
        [],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("explains a refusal escalation and an exhausted fallback chain", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-refusal-fallback-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      // A refusal carries `category` + `explanation`, never `reason`.
      yield* Queue.offer(fake.events, {
        type: "refusal_fallback",
        category: "safety",
        explanation: "declined to write the exploit",
        from: "anthropic/claude-sonnet",
        to: "exowatt/sol",
        rung: 1,
        chainLength: 2,
      });
      // An exhausted chain names no model at all: only `from` and `tried`.
      yield* Queue.offer(fake.events, {
        type: "refusal_fallback_exhausted",
        category: "safety",
        explanation: undefined,
        from: "exowatt/sol",
        tried: ["anthropic/claude-sonnet", "exowatt/sol"],
      });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      const warnings = events.filter((event) => event.type === "runtime.warning");
      assert.deepStrictEqual(
        warnings.map((event) => event.payload.message),
        [
          "Phi rerouted to exowatt/sol",
          "Phi exhausted its fallback chain after exowatt/sol (tried: anthropic/claude-sonnet, exowatt/sol)",
        ],
      );
      assert.deepStrictEqual(warnings[0]?.payload.detail, {
        event: "refusal_fallback",
        from: "anthropic/claude-sonnet",
        to: "exowatt/sol",
        reason: "declined to write the exploit",
      });
      assert.deepStrictEqual(warnings[1]?.payload.detail, {
        event: "refusal_fallback_exhausted",
        from: "exowatt/sol",
        reason: "safety",
        tried: ["anthropic/claude-sonnet", "exowatt/sol"],
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reads Phi's model list once per session", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      let modelListReads = 0;
      const connection: PhiRpcConnection = {
        ...fake.connection,
        request: (record, timeoutMs) => {
          if (record.type !== "get_available_models") {
            return fake.connection.request(record, timeoutMs);
          }
          modelListReads += 1;
          return Effect.succeed({
            models: [
              { provider: "exowatt", id: "terra", reasoning: true },
              { provider: "exowatt", id: "sol", reasoning: true },
            ],
          });
        },
      };
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(connection),
      });
      const threadId = ThreadId.make("phi-model-list-memoisation-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      fake.requested.length = 0;

      for (const model of ["exowatt/terra", "exowatt/sol", "exowatt/terra"]) {
        yield* adapter.setModelSelection!({
          threadId,
          modelSelection: { instanceId: ProviderInstanceId.make("phi"), model },
        });
      }

      assert.equal(modelListReads, 1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("sends no thinking level when Phi cannot list its models", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      let modelListReads = 0;
      const connection: PhiRpcConnection = {
        ...fake.connection,
        request: (record, timeoutMs) => {
          if (record.type !== "get_available_models") {
            return fake.connection.request(record, timeoutMs);
          }
          modelListReads += 1;
          return Effect.fail(
            new PhiRpcError({ operation: "get_available_models", detail: "injected failure" }),
          );
        },
      };
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(connection),
      });
      const threadId = ThreadId.make("phi-model-list-failure-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      fake.requested.length = 0;

      // A failed probe is cached too: guessing a level is what sent the gateway
      // an effort it rejects, and asking again every turn is no better.
      for (const model of ["exowatt/terra", "exowatt/sol"]) {
        yield* adapter.setModelSelection!({
          threadId,
          modelSelection: { instanceId: ProviderInstanceId.make("phi"), model },
        });
      }
      assert.deepStrictEqual(
        fake.requested.filter((record) => record.type === "set_thinking_level"),
        [],
      );
      assert.equal(modelListReads, 1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("sends the target model's default thinking level when the pick carries none", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const connection: PhiRpcConnection = {
        ...fake.connection,
        request: (record, timeoutMs) =>
          record.type === "get_available_models"
            ? Effect.succeed({
                models: [
                  {
                    provider: "exowatt",
                    id: "terra",
                    reasoning: true,
                    // No `medium`: the old hard-coded default was rejected by
                    // the gateway as an invalid effort level.
                    thinkingLevelMap: { minimal: null, low: null, medium: null, high: "high" },
                  },
                  { provider: "exowatt", id: "sol", reasoning: false },
                ],
              })
            : fake.connection.request(record, timeoutMs),
      };
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(connection),
      });
      const threadId = ThreadId.make("phi-thinking-default-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      fake.requested.length = 0;

      yield* adapter.setModelSelection!({
        threadId,
        modelSelection: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "exowatt/terra",
          options: [{ id: "thinkingLevel", value: "high" }],
        },
      });
      // An explicit pick is sent as-is.
      assert.deepStrictEqual(
        fake.requested.filter((record) => record.type === "set_thinking_level"),
        [{ type: "set_thinking_level", level: "high" }],
      );

      fake.requested.length = 0;
      yield* adapter.setModelSelection!({
        threadId,
        modelSelection: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "exowatt/sol",
        },
      });
      // A non-reasoning model has no level to derive, so nothing leaks.
      assert.deepStrictEqual(
        fake.requested.filter((record) => record.type === "set_thinking_level"),
        [],
      );

      fake.requested.length = 0;
      yield* adapter.setModelSelection!({
        threadId,
        modelSelection: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "exowatt/terra",
        },
      });
      // Back on a reasoning model with no explicit pick: send the level the
      // model supports rather than leaving the previous one in place.
      assert.deepStrictEqual(
        fake.requested.filter((record) => record.type === "set_thinking_level"),
        [{ type: "set_thinking_level", level: "high" }],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("names the served model when a Phi model request fails on a fallback", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-error-served-model-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          provider: "exowatt",
          model: "terra",
          responseModel: "claude-fable-5",
          stopReason: "error",
          errorMessage: "400: Invalid effort level",
        },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      const errors = events.filter((event) => event.type === "runtime.error");
      assert.deepStrictEqual(
        errors.map((event) => event.payload.message),
        [
          "Phi model request failed (requested exowatt/terra, served claude-fable-5): 400: Invalid effort level",
        ],
      );
      // No second row: the error already names both models.
      assert.deepStrictEqual(
        events
          .filter((event) => event.type === "runtime.warning")
          .map((event) => event.payload.message),
        [],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("does not re-attribute an error Phi already attributed", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-error-attribution-once-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      // Phi (#44) prefixes the provider body itself.
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          provider: "exowatt",
          model: "terra",
          responseModel: "claude-fable-5",
          stopReason: "error",
          errorMessage: "exowatt/terra (gateway served claude-fable-5): 400: Invalid effort level",
        },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      assert.deepStrictEqual(
        events
          .filter((event) => event.type === "runtime.error")
          .map((event) => event.payload.message),
        [
          "Phi model request failed: exowatt/terra (gateway served claude-fable-5): 400: Invalid effort level",
        ],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("kills Phi when tool execution arrives outside a P3 turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-desync-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* Queue.offer(fake.events, {
        type: "tool_execution_start",
        toolCallId: "hidden-tool",
        toolName: "bash",
        args: { command: "echo unsafe" },
      });

      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      assert.deepStrictEqual(
        events.map((event) => event.type),
        ["session.started", "thread.started", "runtime.error", "session.exited"],
      );
      assert.equal(fake.wasTerminated(), true);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("routes Phi tool approvals through P3 requests", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;

      const threadId = ThreadId.make("phi-approval-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "run a command" });
      yield* Queue.offer(fake.events, {
        type: "extension_ui_request",
        id: "phi-confirm-1",
        method: "confirm",
        title: "Allow Phi tool: bash?",
        message: "Run bash with these arguments?",
      });
      yield* Effect.forEach(Array.from({ length: 5 }), () => Effect.yieldNow, {
        discard: true,
      });

      const opened = events.find((event) => event.type === "request.opened");
      assert.equal(opened?.type, "request.opened");
      yield* adapter.respondToRequest(
        threadId,
        ApprovalRequestId.make(opened!.requestId!),
        "accept",
      );

      assert.deepStrictEqual(fake.sent.at(-1), {
        type: "extension_ui_response",
        id: "phi-confirm-1",
        confirmed: true,
      });
      assert.equal(events.at(-1)?.type, "request.resolved");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("drops transient Phi extension UI chrome but preserves notifications", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-extension-ui-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      for (const [id, method, field] of [
        ["status", "setStatus", { statusText: "⚒ 1 subagent 4m23s" }],
        ["widget", "setWidget", { message: "live widget" }],
        ["title", "setTitle", { title: "live title" }],
        ["editor", "set_editor_text", { message: "draft" }],
      ] as const) {
        yield* Queue.offer(fake.events, {
          type: "extension_ui_request",
          id: `phi-${id}`,
          method,
          ...field,
        });
      }
      yield* Queue.offer(fake.events, {
        type: "extension_ui_request",
        id: "phi-notify",
        method: "notify",
        message: "\u001b[38;5;109mImportant\u001b[39m notice",
      });
      yield* Effect.forEach(Array.from({ length: 5 }), () => Effect.yieldNow, {
        discard: true,
      });

      const warnings = events.filter((event) => event.type === "runtime.warning");
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0]?.payload.message, "Important notice");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("tracks background Phi subagents from launch through delivered results", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const superviewEvents = yield* Queue.unbounded<PhiRpcRecord>();
      let launchEnv: NodeJS.ProcessEnv | undefined;
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: (options) => {
          launchEnv = options.env;
          return Effect.succeed(fake.connection);
        },
        makeSuperviewListener: () =>
          Effect.succeed({ socketPath: "/tmp/p3-phi-sv-test.sock", events: superviewEvents }),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-subagent-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      assert.equal(launchEnv?.PI_SUPERVIEW_SOCKET_PATH, "/tmp/p3-phi-sv-test.sock");
      assert.ok(launchEnv?.PI_SUPERVIEW_SPOOL_PATH?.endsWith("superview-spool.jsonl"));

      // Turn 1: the parent launches a background subagent and settles.
      yield* adapter.sendTurn({ threadId, input: "delegate this" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "tool_execution_start",
        toolCallId: "call-1",
        toolName: "subagent",
        args: { task: "Audit the auth module", name: "auditor" },
      });
      yield* Queue.offer(fake.events, {
        type: "tool_execution_end",
        toolCallId: "call-1",
        toolName: "subagent",
        isError: false,
        result: {
          content: [{ type: "text", text: "Launched 1 subagent in the background" }],
          details: {
            mode: "single",
            background: true,
            runs: [
              {
                runId: "run-1",
                handle: "auditor-AB12",
                name: "auditor",
                task: "Audit the auth module",
                model: "anthropic/claude-sonnet",
                status: "pending",
                usage: { input: 0, output: 0, turns: 0, toolCalls: 0, cost: 0 },
                timeline: [],
                finalText: "",
                // Exowatt: a Command Center listener names the thread it watches.
                monitorTarget: { threadId: "thread-watched" },
              },
            ],
          },
        },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Delegated." }] },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      // Live progress arrives over the superview socket between turns.
      yield* Queue.offer(superviewEvents, {
        v: 1,
        event: "subagent_update",
        ts: 1,
        agent: {
          agentKey: "run-1",
          runId: "run-1",
          handle: "auditor-AB12",
          displayName: "auditor",
          kind: "subagent",
          status: "working",
          activity: { tool: "read src/auth.ts" },
          safeActivity: { kind: "tool", name: "read" },
          turns: 2,
          tokens: { input: 1200, output: 300 },
          costUsd: 0.01,
          startedAt: 1_000,
        },
      });
      yield* Queue.offer(superviewEvents, { v: 1, event: "heartbeat", ts: 2, agents: ["run-1"] });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      // Phi delivers the results as a follow-up that opens its own run.
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "message_start",
        message: { role: "custom", customType: "subagent-results", content: "results" },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: {
          role: "custom",
          customType: "subagent-results",
          content: "[subagent results — single, 1 agent]\nAll good.",
          details: {
            mode: "single",
            runs: [
              {
                runId: "run-1",
                name: "auditor",
                task: "Audit the auth module",
                model: "anthropic/claude-sonnet",
                status: "done",
                usage: { input: 1500, output: 400, turns: 3, toolCalls: 4, cost: 0.02 },
                timeline: [],
                finalText: "Auth module looks solid.",
                startedAt: 1_000,
                endedAt: 9_000,
              },
            ],
          },
        },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Summary: fine." }] },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      assert.deepStrictEqual(
        events.map((event) => event.type),
        [
          "session.started",
          "thread.started",
          "turn.started",
          "item.started",
          "item.completed",
          "task.started",
          "task.progress",
          "item.completed",
          "turn.completed",
          "task.progress",
          "turn.started",
          "task.completed",
          "item.completed",
          "turn.completed",
        ],
      );
      const started = events.find((event) => event.type === "task.started");
      assert.equal(started?.type, "task.started");
      if (started?.type !== "task.started") return;
      assert.equal(started.payload.taskId, "run-1");
      assert.equal(started.payload.title, "auditor");
      assert.equal(started.payload.description, "Audit the auth module");
      assert.equal(started.payload.toolUseId, "call-1");
      assert.equal(started.payload.model, "anthropic/claude-sonnet");
      assert.deepStrictEqual(started.payload.monitorTarget, { threadId: "thread-watched" });

      const progress = events.filter((event) => event.type === "task.progress");
      assert.equal(progress[0]?.type, "task.progress");
      if (progress[0]?.type === "task.progress") {
        assert.equal(progress[0].payload.status, "pending");
      }
      assert.equal(progress[1]?.type, "task.progress");
      if (progress[1]?.type === "task.progress") {
        assert.equal(progress[1].payload.status, "running");
        assert.equal(progress[1].payload.summary, "read src/auth.ts");
        assert.equal(progress[1].payload.lastToolName, "read");
        assert.equal(progress[1].payload.typedUsage?.totalTokens, 1500);
        assert.equal(progress[1].turnId, undefined);
        // The superview row did not repeat the target; the adapter remembers it
        // so every row of the task stays self-describing.
        assert.deepStrictEqual(progress[1].payload.monitorTarget, { threadId: "thread-watched" });
      }

      const completed = events.find((event) => event.type === "task.completed");
      assert.equal(completed?.type, "task.completed");
      if (completed?.type !== "task.completed") return;
      assert.equal(completed.payload.status, "completed");
      assert.equal(completed.payload.summary, "Auth module looks solid.");
      assert.equal(completed.payload.resultOrigin, "subagent-results");
      assert.deepStrictEqual(completed.payload.monitorTarget, { threadId: "thread-watched" });
      assert.equal(completed.payload.typedUsage?.totalTokens, 1900);
      assert.equal(completed.payload.typedUsage?.durationMs, 8_000);
      assert.equal(fake.wasTerminated(), false);
    }).pipe(Effect.provide(testLayer)),
  );

  // Recorded from the real phi binary: superview writes `subagent_end` to the
  // socket before Phi queues the `subagent-results` follow-up, so the first
  // terminal snapshot never carries finalText / toolCalls / cost.
  it.effect("enriches a superview-ended subagent once the results message lands", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const superviewEvents = yield* Queue.unbounded<PhiRpcRecord>();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
        makeSuperviewListener: () =>
          Effect.succeed({ socketPath: "/tmp/p3-phi-sv-test-3.sock", events: superviewEvents }),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-subagent-order-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      const runId = "01a06399-fda5-7f31-b53e-694cecb40df5";

      yield* adapter.sendTurn({ threadId, input: "delegate this" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "tool_execution_end",
        toolCallId: "tooluse_1",
        toolName: "subagent",
        isError: false,
        result: {
          content: [{ type: "text", text: "Launched 1 subagent in the background" }],
          details: {
            mode: "single",
            background: true,
            runs: [
              {
                runId,
                handle: "probe-6c78",
                id: runId,
                name: "probe",
                task: "Reply with only the single word pong.",
                status: "pending",
                usage: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  cost: 0,
                  turns: 0,
                  toolCalls: 0,
                },
                timeline: [],
                finalText: "",
                model: "exowatt/fable",
                startedAt: 1_788_377_431_462,
              },
            ],
          },
        },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Launched." }] },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      const superviewAgent = {
        agentKey: runId,
        runId,
        handle: "probe-6c78",
        displayName: "probe",
        kind: "subagent",
        pid: 23765,
        model: "exowatt/fable",
        turns: 1,
        tokens: { input: 22929, output: 4 },
        costUsd: 0.22949,
        startedAt: 1_788_377_431_462,
        source: "socket",
      };
      yield* Queue.offer(superviewEvents, {
        v: 1,
        event: "subagent_update",
        ts: 1_788_377_434_100,
        agent: {
          ...superviewAgent,
          status: "working",
          activity: { tool: "thinking" },
          safeActivity: "thinking",
        },
      });
      yield* Queue.offer(superviewEvents, {
        v: 1,
        event: "subagent_end",
        ts: 1_788_377_434_150,
        agent: {
          ...superviewAgent,
          status: "done",
          activity: { tool: "done" },
          safeActivity: "done",
          endedAt: 1_788_377_434_150,
        },
      });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      const resultsMessage = {
        role: "custom",
        customType: "subagent-results",
        content: "[subagent results — single, 1 agent · 1 turn · ↑23k · ↓4 · $0.229]\n\npong",
        display: true,
        details: {
          mode: "single",
          runs: [
            {
              runId,
              handle: "probe-6c78",
              id: runId,
              name: "probe",
              task: "Reply with only the single word pong.",
              status: "done",
              usage: {
                input: 22929,
                output: 4,
                cacheRead: 0,
                cacheWrite: 0,
                cost: 0.22949,
                contextTokens: 22933,
                turns: 1,
                toolCalls: 0,
              },
              timeline: [{ kind: "text", text: "pong" }],
              finalText: "pong",
              model: "exowatt/fable",
              startedAt: 1_788_377_431_462,
              activity: "done",
              stopReason: "stop",
              exitCode: 0,
              endedAt: 1_788_377_434_150,
            },
          ],
        },
      };
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, { type: "message_start", message: resultsMessage });
      yield* Queue.offer(fake.events, { type: "message_end", message: resultsMessage });
      // Phi replays the same custom message on resume; it must not re-emit.
      yield* Queue.offer(fake.events, { type: "message_end", message: resultsMessage });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "It said pong." }] },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      const taskEvents = events.filter((event) => event.type.startsWith("task."));
      assert.deepStrictEqual(
        taskEvents.map((event) => event.type),
        ["task.started", "task.progress", "task.progress", "task.completed", "task.completed"],
      );
      const completions = taskEvents.filter((event) => event.type === "task.completed");
      const [bare, enriched] = completions;
      assert.equal(bare?.type, "task.completed");
      assert.equal(enriched?.type, "task.completed");
      if (bare?.type !== "task.completed" || enriched?.type !== "task.completed") return;
      assert.equal(bare.payload.taskId, runId);
      assert.equal(bare.payload.status, "completed");
      assert.equal(bare.payload.summary, undefined);
      assert.equal(bare.payload.resultOrigin, undefined);
      assert.equal(enriched.payload.taskId, runId);
      assert.equal(enriched.payload.status, "completed");
      assert.equal(enriched.payload.summary, "pong");
      assert.equal(enriched.payload.resultOrigin, "subagent-results");
      assert.equal(enriched.payload.typedUsage?.toolUses, 0);
      assert.equal(enriched.payload.typedUsage?.totalTokens, 22933);
      assert.equal(enriched.payload.typedUsage?.durationMs, 2_688);
      assert.equal(enriched.payload.toolUseId, "tooluse_1");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reports failed and lost Phi subagents as terminal tasks", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const superviewEvents = yield* Queue.unbounded<PhiRpcRecord>();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
        makeSuperviewListener: () =>
          Effect.succeed({ socketPath: "/tmp/p3-phi-sv-test-2.sock", events: superviewEvents }),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-subagent-failure-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      // A resumed session announces children that died with the previous
      // process. This adapter never saw them launch, but the client still
      // shows them running from the earlier session, so they close by run id.
      yield* Queue.offer(fake.events, {
        type: "message_start",
        message: { role: "custom", customType: "subagent-lost", content: "lost" },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: {
          role: "custom",
          customType: "subagent-lost",
          content: "lost",
          details: { runIds: ["unknown-run"], names: ["ghost"] },
        },
      });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      yield* adapter.sendTurn({ threadId, input: "go" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "tool_execution_end",
        toolCallId: "call-2",
        toolName: "subagent",
        result: {
          content: [],
          details: {
            mode: "parallel",
            background: true,
            runs: [
              { runId: "run-a", name: "alpha", task: "A", status: "running" },
              { runId: "run-b", name: "beta", task: "B", status: "running" },
            ],
          },
        },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Queue.offer(superviewEvents, {
        v: 1,
        event: "subagent_end",
        ts: 3,
        agent: {
          agentKey: "run-a",
          runId: "run-a",
          displayName: "alpha",
          kind: "subagent",
          status: "failed",
          activity: { tool: "killed: stalled" },
          turns: 1,
          tokens: { input: 10, output: 5 },
          startedAt: 1_000,
          endedAt: 2_000,
        },
      });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: {
          role: "custom",
          customType: "subagent-lost",
          content: "lost",
          details: { runIds: ["run-b"], names: ["beta"] },
        },
      });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      const terminal = events.filter(
        (event) => event.type === "task.updated" || event.type === "task.completed",
      );
      assert.deepStrictEqual(
        terminal.map((event): ReadonlyArray<string | undefined> => [
          event.type,
          event.payload.taskId,
          event.payload.status,
        ]),
        [
          ["task.updated", "unknown-run", "interrupted"],
          ["task.completed", "unknown-run", "stopped"],
          ["task.updated", "run-a", "failed"],
          ["task.completed", "run-a", "failed"],
          ["task.updated", "run-b", "interrupted"],
          ["task.completed", "run-b", "stopped"],
        ],
      );
      const ghost = terminal[0];
      if (ghost?.type === "task.updated") {
        assert.equal(ghost.payload.title, "ghost");
        assert.equal(ghost.payload.taskType, "subagent");
      }
      assert.equal(
        events.some((event) => event.type === "task.started"),
        true,
      );
      assert.equal(
        events.filter(
          (event) => event.type === "task.started" && event.payload.taskId === "unknown-run",
        ).length,
        0,
      );
      assert.equal(fake.wasTerminated(), false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "surfaces an errored Phi assistant message as a full runtime error and fails the turn",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePhiConnection();
        const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
          runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
          makeConnection: () => Effect.succeed(fake.connection),
        });
        const events: ProviderRuntimeEvent[] = [];
        yield* Stream.runForEach(adapter.streamEvents, (event) =>
          Effect.sync(() => void events.push(event)),
        ).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        const threadId = ThreadId.make("phi-model-error-test");
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("phi"),
          cwd: process.cwd(),
          runtimeMode: "full-access",
        });
        const gatewayError = `400: {"message":"litellm.BadRequestError: BedrockException - tools.0.custom.strict: Extra inputs are not permitted. Received Model Group=fable Available Model Group Fallbacks=['opus'] Error doing the fallback: litellm.RateLimitError: Too many tokens per day, please wait before trying again. ${"x".repeat(400)}","code":"400"}`;
        yield* adapter.sendTurn({ threadId, input: "hello" });
        yield* Queue.offer(fake.events, { type: "agent_start" });
        yield* Queue.offer(fake.events, {
          type: "message_start",
          message: { role: "assistant", content: [] },
        });
        yield* Queue.offer(fake.events, {
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            provider: "exowatt",
            model: "fable",
            stopReason: "error",
            errorMessage: gatewayError,
          },
        });
        yield* Queue.offer(fake.events, { type: "agent_settled" });
        yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
          discard: true,
        });

        const errors = events.filter((event) => event.type === "runtime.error");
        assert.equal(errors.length, 1);
        assert.equal(
          errors[0]?.payload.message,
          `Phi model request failed (exowatt/fable): ${gatewayError}`,
        );
        const completed = events.find((event) => event.type === "turn.completed");
        assert.deepStrictEqual(completed?.payload, {
          state: "failed",
          errorMessage: `Phi model request failed (exowatt/fable): ${gatewayError}`,
        });
        assert.equal(fake.wasTerminated(), false);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("keeps the turn completed when Phi recovers after a model error", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-model-error-recovery-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          provider: "exowatt",
          model: "fable",
          stopReason: "error",
          errorMessage: "429: rate limited",
        },
      });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Recovered." }],
          provider: "exowatt",
          model: "fable",
          responseModel: "fable",
          stopReason: "stop",
        },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      assert.equal(events.filter((event) => event.type === "runtime.error").length, 1);
      const completed = events.find((event) => event.type === "turn.completed");
      assert.deepStrictEqual(completed?.payload, { state: "completed", stopReason: "stop" });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("warns once per turn when the gateway serves a different model than requested", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-model-downgrade-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      const served = (responseModel: string, text: string) =>
        Queue.offer(fake.events, {
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text }],
            provider: "exowatt",
            model: "fable",
            responseModel,
            stopReason: "toolUse",
          },
        });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* served("opus", "one");
      yield* served("opus", "two");
      // Same family under its full id is not a downgrade.
      yield* served("claude-fable-5-1", "three");
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      const warnings = events.filter((event) => event.type === "runtime.warning");
      assert.deepStrictEqual(
        warnings.map((event) => event.payload.message),
        ["Model served by opus: requested exowatt/fable"],
      );
      assert.deepStrictEqual(warnings[0]?.payload.detail, {
        requested: "exowatt/fable",
        served: "opus",
      });
      assert.equal(
        events.some((event) => event.type === "runtime.error"),
        false,
      );

      // A new turn announces the downgrade again.
      yield* adapter.sendTurn({ threadId, input: "again" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* served("opus", "four");
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      assert.equal(events.filter((event) => event.type === "runtime.warning").length, 2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reports each assistant message's token usage with cache split and served model", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-token-usage-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      const assistant = (usage: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
        Queue.offer(fake.events, {
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "ok" }],
            provider: "exowatt",
            model: "fable",
            stopReason: "toolUse",
            usage,
            ...extra,
          },
        });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      // First request writes the whole prompt to cache; nothing read yet.
      yield* assistant(
        { input: 4, output: 164, cacheRead: 0, cacheWrite: 51_678, totalTokens: 51_846 },
        { responseModel: "claude-fable-5-1" },
      );
      // Second request reads it back.
      yield* assistant({
        input: 2,
        output: 149,
        cacheRead: 51_678,
        cacheWrite: 1_086,
        totalTokens: 52_915,
      });
      // A failed message reports nothing usable and must not emit usage.
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          provider: "exowatt",
          model: "fable",
          stopReason: "error",
          errorMessage: "429: rate limited",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
        },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      const usage = events.filter((event) => event.type === "thread.token-usage.updated");
      assert.equal(usage.length, 2);
      assert.deepStrictEqual(usage[0]?.payload.usage, {
        usedTokens: 51_846,
        lastUsedTokens: 51_846,
        maxTokens: 200_000,
        inputTokens: 4,
        cachedInputTokens: 0,
        cacheWriteTokens: 51_678,
        outputTokens: 164,
        lastInputTokens: 4,
        lastCachedInputTokens: 0,
        lastCacheWriteTokens: 51_678,
        lastOutputTokens: 164,
        requestedModel: "exowatt/fable",
        servedModel: "claude-fable-5-1",
      });
      assert.deepStrictEqual(usage[1]?.payload.usage, {
        usedTokens: 52_915,
        lastUsedTokens: 52_915,
        totalProcessedTokens: 104_761,
        maxTokens: 200_000,
        inputTokens: 6,
        cachedInputTokens: 51_678,
        cacheWriteTokens: 52_764,
        outputTokens: 313,
        lastInputTokens: 2,
        lastCachedInputTokens: 51_678,
        lastCacheWriteTokens: 1_086,
        lastOutputTokens: 149,
        requestedModel: "exowatt/fable",
      });
      assert.equal(usage[0]?.turnId !== undefined, true);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reports the model P3 actually set and announces the switch in chat", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-model-switch-test");
      const session = yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      assert.equal(session.model, "anthropic/claude-sonnet");
      assert.equal(
        events.some((event) => event.type === "runtime.warning"),
        false,
      );

      yield* adapter.sendTurn({
        threadId,
        input: "hello",
        modelSelection: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "anthropic/claude-fable-5-1",
        },
      });
      yield* Effect.yieldNow;

      const started = events.find((event) => event.type === "turn.started");
      assert.equal(started?.payload.model, "anthropic/claude-fable-5-1");
      const warnings = events.filter((event) => event.type === "runtime.warning");
      assert.deepStrictEqual(
        warnings.map((event) => event.payload.message),
        ["Phi model changed: anthropic/claude-sonnet → anthropic/claude-fable-5-1"],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("surfaces an awaiting-human workspace-state record as pending user input", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-workspace-state-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "ship it?" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Promote 0.83.0 to LKG, or hold for the CI fix?" }],
        },
      });
      // Phi's emitter runs inside the awaited agent_settled hook, so the
      // record lands just before agent_settled.
      yield* Queue.offer(fake.events, {
        type: "entry_appended",
        entry: {
          type: "custom",
          customType: "workspace-state",
          data: {
            v: 1,
            session_id: "phi-session",
            session_file: "/tmp/phi-session.jsonl",
            cwd: process.cwd(),
            host: "test-host",
            end_state: "awaiting-human",
            question: "Promote 0.83.0 to LKG, or hold for the CI fix?",
            source: "tool",
            ts: 1788314333146,
          },
        },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });

      assert.deepStrictEqual(
        events.map((event) => event.type),
        [
          "session.started",
          "thread.started",
          "turn.started",
          "item.completed",
          "turn.completed",
          "workspace-state.recorded",
          "user-input.requested",
        ],
      );
      const workspaceState = events.at(-2);
      assert.equal(workspaceState?.type, "workspace-state.recorded");
      if (workspaceState?.type !== "workspace-state.recorded") return;
      assert.equal(
        workspaceState.turnId,
        events.findLast((event) => event.type === "turn.completed")?.turnId,
      );
      assert.deepStrictEqual(workspaceState.payload, {
        endState: "awaiting-human",
        question: "Promote 0.83.0 to LKG, or hold for the CI fix?",
        openItems: [],
        requestId: workspaceState.payload.requestId,
        recordedAt: workspaceState.payload.recordedAt,
      });
      const requested = events.at(-1);
      assert.equal(requested?.type, "user-input.requested");
      if (requested?.type !== "user-input.requested") return;
      assert.equal(workspaceState.payload.requestId, requested.requestId);
      // The ask outlives the turn: no turn id, so it is not tied to a settled turn.
      assert.equal(requested.turnId, undefined);
      assert.deepStrictEqual(requested.payload.questions, [
        {
          id: "value",
          header: "Decision",
          question: "Promote 0.83.0 to LKG, or hold for the CI fix?",
          options: [],
          multiSelect: false,
        },
      ]);

      // Answering the question resolves it and becomes the next prompt.
      yield* adapter.respondToUserInput(threadId, ApprovalRequestId.make(requested.requestId!), {
        value: "Promote it.",
      });
      yield* Effect.yieldNow;
      assert.deepStrictEqual(
        events.slice(7).map((event) => event.type),
        ["user-input.resolved", "turn.started"],
      );
      const resolved = events[7];
      assert.equal(resolved?.type, "user-input.resolved");
      if (resolved?.type !== "user-input.resolved") return;
      assert.equal(resolved.requestId, requested.requestId);
      assert.deepStrictEqual(resolved.payload.answers, { value: "Promote it." });
      assert.deepStrictEqual(
        fake.requested.findLast((record) => record.type === "prompt"),
        {
          type: "prompt",
          message: "Promote it.",
        },
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("supersedes an awaiting-human ask when the next turn starts another way", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-workspace-state-supersede-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      const settleAwaitingHuman = (question: string) =>
        Effect.gen(function* () {
          yield* Queue.offer(fake.events, { type: "agent_start" });
          yield* Queue.offer(fake.events, {
            type: "entry_appended",
            entry: {
              type: "custom",
              customType: "workspace-state",
              data: { end_state: "awaiting-human", question, source: "classifier" },
            },
          });
          yield* Queue.offer(fake.events, { type: "agent_settled" });
          yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
            discard: true,
          });
        });

      yield* adapter.sendTurn({ threadId, input: "first" });
      yield* settleAwaitingHuman("Which branch?");
      const first = events.at(-1);
      assert.equal(first?.type, "user-input.requested");

      // A regular prompt (another client, mobile) starts a turn: the ask is
      // resolved empty before the new turn is announced.
      yield* adapter.sendTurn({ threadId, input: "main, go ahead" });
      yield* Effect.yieldNow;
      assert.deepStrictEqual(
        events.slice(-2).map((event) => event.type),
        ["user-input.resolved", "turn.started"],
      );
      const resolved = events.at(-2);
      assert.equal(resolved?.type, "user-input.resolved");
      if (resolved?.type !== "user-input.resolved") return;
      assert.equal(resolved.requestId, first!.requestId);
      assert.deepStrictEqual(resolved.payload.answers, {});
      // The stale request is gone: answering it now is an error, not a prompt.
      const stale = yield* adapter
        .respondToUserInput(threadId, ApprovalRequestId.make(first!.requestId!), { value: "x" })
        .pipe(Effect.result);
      assert.equal(Result.isFailure(stale), true);

      yield* settleAwaitingHuman("Tag it?");
      assert.equal(events.at(-1)?.type, "user-input.requested");
      const sentBefore = fake.sent.length;

      // A Phi-initiated run (background subagent results) also supersedes.
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      assert.deepStrictEqual(
        events.slice(-3).map((event) => event.type),
        ["user-input.resolved", "turn.started", "turn.completed"],
      );
      assert.equal(fake.sent.length, sentBefore);
      assert.equal(fake.wasTerminated(), false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("leaves the thread alone for non-awaiting workspace-state records and older Phi", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-workspace-state-complete-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      const settle = (data: Record<string, unknown> | undefined) =>
        Effect.gen(function* () {
          yield* Queue.offer(fake.events, { type: "agent_start" });
          if (data) {
            yield* Queue.offer(fake.events, {
              type: "entry_appended",
              entry: { type: "custom", customType: "workspace-state", data },
            });
          }
          yield* Queue.offer(fake.events, { type: "agent_settled" });
          yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
            discard: true,
          });
        });

      yield* adapter.sendTurn({ threadId, input: "one" });
      yield* settle({ end_state: "complete", source: "tool" });
      yield* adapter.sendTurn({ threadId, input: "two" });
      yield* settle({ end_state: "mid-work", source: "tool" });
      yield* adapter.sendTurn({ threadId, input: "three" });
      yield* settle({ end_state: "blocked-approval", source: "tool" });
      // Older Phi without the emitter: no record at all.
      yield* adapter.sendTurn({ threadId, input: "four" });
      yield* settle(undefined);
      // Malformed record from some future contract version.
      yield* adapter.sendTurn({ threadId, input: "five" });
      yield* settle({ end_state: "paused", question: "?" });

      assert.equal(
        events.some(
          (event) => event.type === "user-input.requested" || event.type === "user-input.resolved",
        ),
        false,
      );
      assert.equal(events.filter((event) => event.type === "turn.completed").length, 5);
      assert.equal(events.filter((event) => event.type === "workspace-state.recorded").length, 3);
      assert.equal(fake.wasTerminated(), false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("drops a workspace-state record that drains after an interrupted turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-workspace-state-interrupt-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "go" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Effect.yieldNow;
      yield* adapter.interruptTurn(threadId);
      // Phi drains the abort: its emitter still classifies the partial output.
      yield* Queue.offer(fake.events, {
        type: "entry_appended",
        entry: {
          type: "custom",
          customType: "workspace-state",
          data: { end_state: "awaiting-human", question: "Continue?", source: "classifier" },
        },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      assert.deepStrictEqual(
        events.map((event) => event.type),
        ["session.started", "thread.started", "turn.started", "turn.completed"],
      );

      // The next real turn is unaffected by the dropped record.
      yield* adapter.sendTurn({ threadId, input: "again" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      assert.deepStrictEqual(
        events.slice(4).map((event) => event.type),
        ["turn.started", "turn.completed"],
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("resolves an open awaiting-human ask when the Phi session stops or dies", () =>
    Effect.gen(function* () {
      const run = (stop: "stopSession" | "protocolDesync") =>
        Effect.gen(function* () {
          const fake = yield* makeFakePhiConnection();
          const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
            runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
            makeConnection: () => Effect.succeed(fake.connection),
          });
          const events: ProviderRuntimeEvent[] = [];
          yield* Stream.runForEach(adapter.streamEvents, (event) =>
            Effect.sync(() => void events.push(event)),
          ).pipe(Effect.forkChild);
          yield* Effect.yieldNow;
          const threadId = ThreadId.make(`phi-workspace-state-${stop}-test`);
          yield* adapter.startSession({
            threadId,
            provider: ProviderDriverKind.make("phi"),
            cwd: process.cwd(),
            runtimeMode: "approval-required",
          });
          yield* adapter.sendTurn({ threadId, input: "go" });
          yield* Queue.offer(fake.events, { type: "agent_start" });
          yield* Queue.offer(fake.events, {
            type: "entry_appended",
            entry: {
              type: "custom",
              customType: "workspace-state",
              data: { end_state: "awaiting-human", question: "Merge?", source: "tool" },
            },
          });
          yield* Queue.offer(fake.events, { type: "agent_settled" });
          yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
            discard: true,
          });
          const requested = events.at(-1);
          assert.equal(requested?.type, "user-input.requested");
          const before = events.length;

          if (stop === "stopSession") {
            yield* adapter.stopSession(threadId);
          } else {
            // A known event outside a turn is a desync and kills the session.
            yield* Queue.offer(fake.events, {
              type: "tool_execution_start",
              toolCallId: "t1",
              toolName: "bash",
            });
          }
          yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
            discard: true,
          });

          const tail = events.slice(before);
          const resolvedAt = tail.findIndex((event) => event.type === "user-input.resolved");
          const exitedAt = tail.findIndex((event) => event.type === "session.exited");
          assert.notEqual(resolvedAt, -1, `${stop}: ask resolved`);
          assert.notEqual(exitedAt, -1, `${stop}: session exited`);
          // Resolved before the exit lands, so the projection never sees a
          // dead session with an open ask.
          assert.equal(resolvedAt < exitedAt, true, `${stop}: resolved before exit`);
          const resolved = tail[resolvedAt];
          if (resolved?.type !== "user-input.resolved") return;
          assert.equal(resolved.requestId, requested!.requestId);
          assert.deepStrictEqual(resolved.payload.answers, {});
          assert.equal(fake.wasTerminated(), true);
        });
      yield* run("stopSession");
      yield* run("protocolDesync");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reports stale pending requests in the form the reactor recognises", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const threadId = ThreadId.make("phi-stale-request-detail-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      const requestId = ApprovalRequestId.make("00000000-0000-4000-8000-000000000001");
      const approval = yield* adapter
        .respondToRequest(threadId, requestId, "accept")
        .pipe(Effect.result);
      assert.equal(Result.isFailure(approval), true);
      if (Result.isFailure(approval)) {
        assert.equal(
          "detail" in approval.failure ? approval.failure.detail : undefined,
          `Unknown pending approval request: ${requestId}`,
        );
      }
      const userInput = yield* adapter
        .respondToUserInput(threadId, requestId, { value: "x" })
        .pipe(Effect.result);
      assert.equal(Result.isFailure(userInput), true);
      if (Result.isFailure(userInput)) {
        assert.equal(
          "detail" in userInput.failure ? userInput.failure.detail : undefined,
          `Unknown pending user-input request: ${requestId}`,
        );
      }
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("resolves an awaiting-human ask answered with whitespace without starting a turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePhiConnection();
      const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
        makeConnection: () => Effect.succeed(fake.connection),
      });
      const events: ProviderRuntimeEvent[] = [];
      yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => void events.push(event)),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const threadId = ThreadId.make("phi-workspace-state-empty-answer-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "go" });
      yield* Queue.offer(fake.events, { type: "agent_start" });
      yield* Queue.offer(fake.events, {
        type: "entry_appended",
        entry: {
          type: "custom",
          customType: "workspace-state",
          data: { end_state: "awaiting-human", question: "Merge?", source: "tool" },
        },
      });
      yield* Queue.offer(fake.events, { type: "agent_settled" });
      yield* Effect.forEach(Array.from({ length: 10 }), () => Effect.yieldNow, {
        discard: true,
      });
      const requested = events.at(-1);
      assert.equal(requested?.type, "user-input.requested");
      const sentBefore = fake.sent.length;
      const before = events.length;

      yield* adapter.respondToUserInput(threadId, ApprovalRequestId.make(requested!.requestId!), {
        value: "   ",
      });
      yield* Effect.yieldNow;
      assert.deepStrictEqual(
        events.slice(before).map((event) => event.type),
        ["user-input.resolved"],
      );
      assert.equal(fake.sent.length, sentBefore);
      // The ask is gone for good: a second answer is the stale-request error.
      const again = yield* adapter
        .respondToUserInput(threadId, ApprovalRequestId.make(requested!.requestId!), {
          value: "now for real",
        })
        .pipe(Effect.result);
      assert.equal(Result.isFailure(again), true);
    }).pipe(Effect.provide(testLayer)),
  );

  // Exowatt: the Command Center relay profile is applied at launch.
  describe("Command Center relay profile", () => {
    const relaySelection = {
      instanceId: ProviderInstanceId.make("phi"),
      model: "openai/luna",
      options: [
        { id: "thinkingLevel", value: "high" },
        { id: "agentProfile", value: "relay" },
      ],
    };

    const startWith = (
      modelSelection: typeof relaySelection | undefined,
      threadId: ThreadId,
      mcp: boolean,
    ) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePhiConnection();
        let launchEnv: NodeJS.ProcessEnv | undefined;
        const adapter = yield* makePhiAdapter(decodePhiSettings({}), {
          runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
          relayMcpConfigPath: "/tmp/p3-phi-relay-mcp.json",
          makeConnection: (options) => {
            launchEnv = options.env;
            return Effect.succeed(fake.connection);
          },
        });
        if (mcp) {
          McpProviderSession.setMcpProviderSession({
            environmentId: "env-1" as never,
            threadId,
            providerSessionId: "phi-session",
            providerInstanceId: ProviderInstanceId.make("phi"),
            endpoint: "http://127.0.0.1:1/mcp",
            authorizationHeader: "Bearer test",
            capabilities: ["preview", "command-center"],
          });
        } else {
          McpProviderSession.clearMcpProviderSession(threadId);
        }
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("phi"),
          cwd: process.cwd(),
          runtimeMode: "approval-required",
          ...(modelSelection ? { modelSelection } : {}),
        });
        McpProviderSession.clearMcpProviderSession(threadId);
        const thinking = fake.requested
          .filter((record) => record.type === "set_thinking_level")
          .map((record) => (record as { level?: unknown }).level);
        return { launchEnv, thinking };
      });

    it.effect("launches a relay session with thinking off and the relay env", () =>
      Effect.gen(function* () {
        const { launchEnv, thinking } = yield* startWith(
          relaySelection,
          ThreadId.make("phi-relay-on"),
          true,
        );
        assert.equal(launchEnv?.P3_PHI_AGENT_PROFILE, "relay");
        assert.equal(launchEnv?.PHI_MCP_CONFIG, "/tmp/p3-phi-relay-mcp.json");
        assert.equal(launchEnv?.P3_PHI_MCP_ENDPOINT, "http://127.0.0.1:1/mcp");
        // The relay gets its thread tools through Phi's native MCP client, but
        // the extension is told either way; it skips the bridge for relays.
        assert.equal(launchEnv?.P3_PHI_THREAD_TOOLS, "1");
        // The picker asked for "high"; the relay never thinks.
        assert.deepEqual(thinking, ["off"]);
      }).pipe(Effect.provide(testLayer)),
    );

    it.effect("keeps a standard session untouched", () =>
      Effect.gen(function* () {
        const { launchEnv, thinking } = yield* startWith(
          {
            ...relaySelection,
            options: [{ id: "thinkingLevel", value: "high" }],
          },
          ThreadId.make("phi-relay-standard"),
          true,
        );
        assert.equal(launchEnv?.P3_PHI_AGENT_PROFILE, undefined);
        assert.equal(launchEnv?.PHI_MCP_CONFIG, undefined);
        // Exowatt: a standard session gets the thread tools bridged by the extension.
        assert.equal(launchEnv?.P3_PHI_THREAD_TOOLS, "1");
        assert.equal(launchEnv?.PHI_MCP_BROWSER_AUTH, "1");
        assert.deepEqual(thinking, ["high"]);
      }).pipe(Effect.provide(testLayer)),
    );

    it.effect("does not point Phi at an MCP server the thread has no credential for", () =>
      Effect.gen(function* () {
        // No MCP session was issued (the relay tools would be unreachable), so
        // the launch degrades to a plain no-thinking session instead of a
        // relay that cannot reach its own tools.
        const { launchEnv, thinking } = yield* startWith(
          relaySelection,
          ThreadId.make("phi-relay-no-mcp"),
          false,
        );
        assert.equal(launchEnv?.P3_PHI_AGENT_PROFILE, undefined);
        assert.equal(launchEnv?.PHI_MCP_CONFIG, undefined);
        assert.deepEqual(thinking, ["off"]);
      }).pipe(Effect.provide(testLayer)),
    );
  });
});
