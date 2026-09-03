import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EventId,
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
