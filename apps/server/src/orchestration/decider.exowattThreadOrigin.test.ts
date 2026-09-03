import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationCommand,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const now = "2026-09-03T00:00:00.000Z";
const projectId = ProjectId.make("project-origin");
const dispatcherId = ThreadId.make("thread-dispatcher");
const dispatchedId = ThreadId.make("thread-dispatched");
const modelSelection = { instanceId: ProviderInstanceId.make("phi"), model: "luna" };

const seedReadModel = Effect.gen(function* () {
  const withProject = yield* projectEvent(createEmptyReadModel(now), {
    sequence: 1,
    eventId: EventId.make("evt-project"),
    aggregateKind: "project",
    aggregateId: projectId,
    type: "project.created",
    occurredAt: now,
    commandId: CommandId.make("cmd-project"),
    causationEventId: null,
    correlationId: CommandId.make("cmd-project"),
    metadata: {},
    payload: {
      projectId,
      title: "Origin project",
      workspaceRoot: "/tmp/project-origin",
      defaultModelSelection: null,
      scripts: [],
      createdAt: now,
      updatedAt: now,
    },
  });
  return yield* projectEvent(withProject, {
    sequence: 2,
    eventId: EventId.make("evt-dispatcher"),
    aggregateKind: "thread",
    aggregateId: dispatcherId,
    type: "thread.created",
    occurredAt: now,
    commandId: CommandId.make("cmd-dispatcher"),
    causationEventId: null,
    correlationId: CommandId.make("cmd-dispatcher"),
    metadata: {},
    payload: {
      threadId: dispatcherId,
      projectId,
      title: "Command Center",
      modelSelection,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "full-access",
      branch: null,
      worktreePath: null,
      createdAt: now,
      updatedAt: now,
    },
  });
});

function createCommand(
  origin: Extract<OrchestrationCommand, { type: "thread.create" }>["origin"],
): Extract<OrchestrationCommand, { type: "thread.create" }> {
  return {
    type: "thread.create",
    commandId: CommandId.make("cmd-dispatched"),
    threadId: dispatchedId,
    projectId,
    title: "Release watcher",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    branch: null,
    worktreePath: null,
    ...(origin === undefined ? {} : { origin }),
    createdAt: now,
  };
}

it.layer(NodeServices.layer)("decider: Exowatt thread origin", (it) => {
  it.effect("records the dispatching thread on thread.created and the read model", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const origin = { threadId: dispatcherId, agentId: "luna-1", dispatchId: "dispatch-7" };
      const decided = yield* decideOrchestrationCommand({
        command: createCommand(origin),
        readModel,
      });
      const event = Array.isArray(decided) ? decided[0] : decided;
      expect(event?.type).toBe("thread.created");
      if (event?.type !== "thread.created") return;
      expect(event.payload.origin).toEqual(origin);

      const projected = yield* projectEvent(readModel, { ...event, sequence: 3 });
      const thread = projected.threads.find((entry) => entry.id === dispatchedId);
      expect(thread?.origin).toEqual(origin);
      expect(projected.threads.find((entry) => entry.id === dispatcherId)?.origin).toBeUndefined();
    }),
  );

  it.effect("leaves origin off hand-made threads", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const decided = yield* decideOrchestrationCommand({
        command: createCommand(undefined),
        readModel,
      });
      const event = Array.isArray(decided) ? decided[0] : decided;
      if (event?.type !== "thread.created") return;
      expect("origin" in event.payload).toBe(false);
      const projected = yield* projectEvent(readModel, { ...event, sequence: 3 });
      expect("origin" in (projected.threads.find((entry) => entry.id === dispatchedId) ?? {})).toBe(
        false,
      );
    }),
  );

  it.effect("rejects an origin thread that does not exist", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const error = yield* Effect.flip(
        decideOrchestrationCommand({
          command: createCommand({ threadId: ThreadId.make("thread-missing") }),
          readModel,
        }),
      );
      expect(error.message).toContain("thread-missing");
    }),
  );

  it.effect("rejects a thread naming itself as origin", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const error = yield* Effect.flip(
        decideOrchestrationCommand({
          command: createCommand({ threadId: dispatchedId }),
          readModel,
        }),
      );
      expect(error.message).toContain("cannot be its own origin");
    }),
  );
});

const workerId = ThreadId.make("thread-worker");

const seedWithWorker = Effect.gen(function* () {
  const readModel = yield* seedReadModel;
  return yield* projectEvent(readModel, {
    sequence: 3,
    eventId: EventId.make("evt-worker"),
    aggregateKind: "thread",
    aggregateId: workerId,
    type: "thread.created",
    occurredAt: now,
    commandId: CommandId.make("cmd-worker"),
    causationEventId: null,
    correlationId: CommandId.make("cmd-worker"),
    metadata: {},
    payload: {
      threadId: workerId,
      projectId,
      title: "Worker",
      modelSelection,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "full-access",
      branch: null,
      worktreePath: null,
      origin: { threadId: dispatcherId },
      createdAt: now,
      updatedAt: now,
    },
  });
});

function turnStartCommand(
  origin: Extract<OrchestrationCommand, { type: "thread.turn.start" }>["origin"],
): Extract<OrchestrationCommand, { type: "thread.turn.start" }> {
  return {
    type: "thread.turn.start",
    commandId: CommandId.make("cmd-forward"),
    threadId: workerId,
    message: {
      messageId: MessageId.make("message-forwarded"),
      role: "user",
      text: "Ship the release notes too.",
      attachments: [],
    },
    runtimeMode: "full-access",
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    ...(origin === undefined ? {} : { origin }),
    createdAt: now,
  };
}

it.layer(NodeServices.layer)("decider: Exowatt forwarded-turn origin", (it) => {
  it.effect("stamps the relaying thread on the user message and nothing else", () =>
    Effect.gen(function* () {
      const readModel = yield* seedWithWorker;
      const origin = { threadId: dispatcherId, agentId: "relay" };
      const decided = yield* decideOrchestrationCommand({
        command: turnStartCommand(origin),
        readModel,
      });
      const events = Array.isArray(decided) ? decided : [decided];
      const messageSent = events.find((event) => event.type === "thread.message-sent");
      expect(messageSent?.type).toBe("thread.message-sent");
      if (messageSent?.type !== "thread.message-sent") return;
      expect(messageSent.payload.origin).toEqual(origin);
      const turnRequested = events.find((event) => event.type === "thread.turn-start-requested");
      expect(turnRequested && "origin" in turnRequested.payload).toBe(false);

      let projected = readModel;
      let sequence = readModel.snapshotSequence;
      for (const event of events) {
        sequence += 1;
        projected = yield* projectEvent(projected, { ...event, sequence });
      }
      const worker = projected.threads.find((entry) => entry.id === workerId);
      expect(worker?.messages.map((message) => message.origin)).toEqual([origin]);
    }),
  );

  it.effect("leaves origin off a turn typed directly into the thread", () =>
    Effect.gen(function* () {
      const readModel = yield* seedWithWorker;
      const decided = yield* decideOrchestrationCommand({
        command: turnStartCommand(undefined),
        readModel,
      });
      const events = Array.isArray(decided) ? decided : [decided];
      const messageSent = events.find((event) => event.type === "thread.message-sent");
      expect(messageSent && "origin" in messageSent.payload).toBe(false);
    }),
  );

  it.effect("rejects forwarding from a missing thread or from the thread itself", () =>
    Effect.gen(function* () {
      const readModel = yield* seedWithWorker;
      const missing = yield* Effect.flip(
        decideOrchestrationCommand({
          command: turnStartCommand({ threadId: ThreadId.make("thread-missing") }),
          readModel,
        }),
      );
      expect(missing.message).toContain("thread-missing");
      const self = yield* Effect.flip(
        decideOrchestrationCommand({
          command: turnStartCommand({ threadId: workerId }),
          readModel,
        }),
      );
      expect(self.message).toContain("cannot forward a turn to itself");
    }),
  );
});
