import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ApprovalRequestId,
  PhiSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ProviderRuntimeEvent,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import { type PhiRpcConnection, PhiRpcError, type PhiRpcRecord } from "../phi/PhiRpc.ts";
import { makePhiAdapter } from "./PhiAdapter.ts";

const decodePhiSettings = Schema.decodeSync(PhiSettings);

function makeFakePhiConnection() {
  return Effect.gen(function* () {
    const events = yield* Queue.unbounded<PhiRpcRecord, PhiRpcError>();
    const sent: PhiRpcRecord[] = [];
    let terminated = false;
    const state = {
      model: { provider: "anthropic", id: "claude-sonnet" },
      isStreaming: false,
      sessionFile: "/tmp/phi-session.jsonl",
      sessionId: "phi-session",
    };
    const connection: PhiRpcConnection = {
      events,
      send: (record) => Effect.sync(() => void sent.push(record)),
      request: (record) =>
        Effect.succeed(
          record.type === "get_messages"
            ? { messages: [] }
            : record.type === "switch_session"
              ? { cancelled: false }
              : state,
        ),
      exited: Effect.never,
      terminate: Effect.sync(() => {
        terminated = true;
      }),
    };
    return {
      connection,
      events,
      sent,
      wasTerminated: () => terminated,
    };
  });
}

const testLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "p3-phi-adapter-test-",
}).pipe(Layer.provideMerge(NodeServices.layer));

describe("PhiAdapter", () => {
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
      assert.deepStrictEqual(fake.sent[0], { type: "prompt", message: "hello" });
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

  it.effect("strips terminal escape codes from Phi extension status text", () =>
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
      const threadId = ThreadId.make("phi-ansi-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("phi"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* Queue.offer(fake.events, {
        type: "extension_ui_request",
        id: "phi-status-1",
        method: "setStatus",
        statusText: "\u001b[38;5;109m●\u001b[39m \u001b[38;5;244mponytail: \u001b[39m⚡ FULL",
      });
      yield* Queue.offer(fake.events, {
        type: "extension_ui_request",
        id: "phi-status-2",
        method: "setStatus",
        statusText: "\u001b[2K\u001b[0m",
      });
      yield* Effect.forEach(Array.from({ length: 5 }), () => Effect.yieldNow, {
        discard: true,
      });

      const warnings = events.filter((event) => event.type === "runtime.warning");
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0]?.payload.message, "● ponytail: ⚡ FULL");
    }).pipe(Effect.provide(testLayer)),
  );
});
