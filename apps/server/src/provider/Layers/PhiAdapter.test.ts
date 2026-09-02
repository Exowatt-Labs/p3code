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
      }

      const completed = events.find((event) => event.type === "task.completed");
      assert.equal(completed?.type, "task.completed");
      if (completed?.type !== "task.completed") return;
      assert.equal(completed.payload.status, "completed");
      assert.equal(completed.payload.summary, "Auth module looks solid.");
      assert.equal(completed.payload.typedUsage?.totalTokens, 1900);
      assert.equal(completed.payload.typedUsage?.durationMs, 8_000);
      assert.equal(fake.wasTerminated(), false);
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
      // A resumed session announces children that died with the previous process.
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
        terminal.map(
          (event): ReadonlyArray<string | undefined> => [
            event.type,
            event.payload.taskId,
            event.payload.status,
          ],
        ),
        [
          ["task.updated", "run-a", "failed"],
          ["task.completed", "run-a", "failed"],
          ["task.updated", "run-b", "interrupted"],
          ["task.completed", "run-b", "stopped"],
        ],
      );
      assert.equal(fake.wasTerminated(), false);
    }).pipe(Effect.provide(testLayer)),
  );
});
