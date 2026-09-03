import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_THREAD_SUPERVISION_POLICY,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const now = "2026-09-03T00:00:00.000Z";
const projectId = ProjectId.make("project-supervision");
const supervisorId = ThreadId.make("thread-command-center");
const workerId = ThreadId.make("thread-worker");
const modelSelection = { instanceId: ProviderInstanceId.make("phi"), model: "luna" };

const threadCreated = (
  sequence: number,
  threadId: ThreadId,
  title: string,
): OrchestrationEvent => ({
  sequence,
  eventId: EventId.make(`evt-${threadId}`),
  aggregateKind: "thread",
  aggregateId: threadId,
  type: "thread.created",
  occurredAt: now,
  commandId: CommandId.make(`cmd-${threadId}`),
  causationEventId: null,
  correlationId: CommandId.make(`cmd-${threadId}`),
  metadata: {},
  payload: {
    threadId,
    projectId,
    title,
    modelSelection,
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    runtimeMode: "full-access",
    branch: null,
    worktreePath: null,
    createdAt: now,
    updatedAt: now,
  },
});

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
      title: "Supervision project",
      workspaceRoot: "/tmp/project-supervision",
      defaultModelSelection: null,
      scripts: [],
      createdAt: now,
      updatedAt: now,
    },
  });
  const withSupervisor = yield* projectEvent(
    withProject,
    threadCreated(2, supervisorId, "Command Center"),
  );
  return yield* projectEvent(withSupervisor, threadCreated(3, workerId, "Release watcher"));
});

const decideOne = (command: OrchestrationCommand, readModel: OrchestrationReadModel) =>
  decideOrchestrationCommand({ command, readModel }).pipe(
    Effect.map((decided) => (Array.isArray(decided) ? decided[0] : decided)),
  );

const setCommand = (
  overrides: Partial<Extract<OrchestrationCommand, { type: "thread.supervision.set" }>> = {},
): Extract<OrchestrationCommand, { type: "thread.supervision.set" }> => ({
  type: "thread.supervision.set",
  commandId: CommandId.make("cmd-supervise"),
  threadId: workerId,
  ...overrides,
});

it.layer(NodeServices.layer)("decider: Exowatt thread supervision", (it) => {
  it.effect("puts a thread under the default policy with fresh counters", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const event = yield* decideOne(setCommand({ supervisorThreadId: supervisorId }), readModel);
      expect(event?.type).toBe("thread.supervision.set");
      if (event?.type !== "thread.supervision.set") return;
      expect(event.payload.supervision).toEqual({
        supervisorThreadId: supervisorId,
        policy: DEFAULT_THREAD_SUPERVISION_POLICY,
        step: null,
        failureCount: 0,
        restartCount: 0,
        hold: null,
        lastActionAt: null,
        updatedAt: event.payload.updatedAt,
      });

      const projected = yield* projectEvent(readModel, { ...event, sequence: 4 });
      expect(projected.threads.find((entry) => entry.id === workerId)?.supervision).toEqual(
        event.payload.supervision,
      );
      expect(
        projected.threads.find((entry) => entry.id === supervisorId)?.supervision,
      ).toBeUndefined();
    }),
  );

  it.effect("merges a partial policy over the current one and releases a hold", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const first = yield* decideOne(
        setCommand({ supervisorThreadId: supervisorId, policy: { idleThresholdMs: 60_000 } }),
        readModel,
      );
      if (first?.type !== "thread.supervision.set") return;
      // Simulate supervisor bookkeeping (a held thread) before the refresh.
      const held = yield* projectEvent(readModel, {
        ...first,
        sequence: 4,
        payload: {
          ...first.payload,
          supervision: {
            ...first.payload.supervision,
            step: "2/5 Wire the API",
            failureCount: 3,
            restartCount: 1,
            hold: { reason: "3 failures on the same step", step: "2/5 Wire the API", heldAt: now },
            lastActionAt: now,
          },
        },
      });
      expect(held.threads.find((entry) => entry.id === workerId)?.supervision?.hold).not.toBeNull();

      const second = yield* decideOne(
        setCommand({
          commandId: CommandId.make("cmd-release"),
          policy: { maxFailuresPerStep: 5 },
        }),
        held,
      );
      if (second?.type !== "thread.supervision.set") return;
      expect(second.payload.supervision).toEqual({
        // Omitted supervisor keeps the current one.
        supervisorThreadId: supervisorId,
        policy: {
          idleThresholdMs: 60_000,
          maxSessionRestarts: DEFAULT_THREAD_SUPERVISION_POLICY.maxSessionRestarts,
          maxFailuresPerStep: 5,
        },
        step: null,
        failureCount: 0,
        restartCount: 0,
        hold: null,
        lastActionAt: null,
        updatedAt: second.payload.updatedAt,
      });
    }),
  );

  it.effect("accepts a hand-set supervision (no supervisor thread)", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const event = yield* decideOne(setCommand(), readModel);
      if (event?.type !== "thread.supervision.set") return;
      expect(event.payload.supervision.supervisorThreadId).toBeNull();
      const explicitNull = yield* decideOne(setCommand({ supervisorThreadId: null }), readModel);
      if (explicitNull?.type !== "thread.supervision.set") return;
      expect(explicitNull.payload.supervision.supervisorThreadId).toBeNull();
    }),
  );

  it.effect("rejects a missing supervisor thread and self-supervision", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const missing = yield* Effect.flip(
        decideOrchestrationCommand({
          command: setCommand({ supervisorThreadId: ThreadId.make("thread-nope") }),
          readModel,
        }),
      );
      expect(missing._tag).toBe("OrchestrationCommandInvariantError");
      const self = yield* Effect.flip(
        decideOrchestrationCommand({
          command: setCommand({ supervisorThreadId: workerId }),
          readModel,
        }),
      );
      expect(self._tag).toBe("OrchestrationCommandInvariantError");
      expect(self.message).toContain("cannot supervise itself");
    }),
  );

  it.effect("rejects supervising an archived thread", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const archived = yield* projectEvent(readModel, {
        sequence: 4,
        eventId: EventId.make("evt-archived"),
        aggregateKind: "thread",
        aggregateId: workerId,
        type: "thread.archived",
        occurredAt: now,
        commandId: CommandId.make("cmd-archive"),
        causationEventId: null,
        correlationId: CommandId.make("cmd-archive"),
        metadata: {},
        payload: { threadId: workerId, archivedAt: now, updatedAt: now },
      });
      const rejected = yield* Effect.flip(
        decideOrchestrationCommand({ command: setCommand(), readModel: archived }),
      );
      expect(rejected._tag).toBe("OrchestrationCommandInvariantError");
    }),
  );

  it.effect("records supervisor interventions against per-step counters", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const set = yield* decideOne(setCommand({ supervisorThreadId: supervisorId }), readModel);
      if (set?.type !== "thread.supervision.set") return;
      let model = yield* projectEvent(readModel, { ...set, sequence: 4 });
      let sequence = 5;
      const record = (
        overrides: Partial<Extract<OrchestrationCommand, { type: "thread.supervision.record" }>>,
      ) =>
        Effect.gen(function* () {
          const event = yield* decideOne(
            {
              type: "thread.supervision.record",
              commandId: CommandId.make(`cmd-record-${sequence}`),
              threadId: workerId,
              snapshotSequence: sequence - 1,
              action: "resume",
              step: "2/5 Wire the API",
              ...overrides,
            },
            model,
          );
          expect(event?.type).toBe("thread.supervision.set");
          if (event?.type !== "thread.supervision.set") return null;
          model = yield* projectEvent(model, { ...event, sequence: sequence++ });
          return event.payload.supervision;
        });

      // A resume on a step counts one failure and stamps lastActionAt.
      const resumed = yield* record({ action: "resume" });
      expect(resumed).toMatchObject({
        supervisorThreadId: supervisorId,
        step: "2/5 Wire the API",
        failureCount: 1,
        restartCount: 0,
        hold: null,
      });
      expect(resumed?.lastActionAt).not.toBeNull();

      // A restart on the same step counts both counters.
      const restarted = yield* record({ action: "restart" });
      expect(restarted).toMatchObject({ failureCount: 2, restartCount: 1 });

      // Progress to a new step wipes the slate before counting.
      const progressed = yield* record({ action: "resume", step: "3/5 Ship it" });
      expect(progressed).toMatchObject({
        step: "3/5 Ship it",
        failureCount: 1,
        restartCount: 0,
      });

      // A hold keeps the counters, records why, and does not count as an action.
      const held = yield* record({ action: "hold", step: "3/5 Ship it", reason: "failure-limit" });
      expect(held).toMatchObject({
        step: "3/5 Ship it",
        failureCount: 1,
        restartCount: 0,
        hold: { reason: "failure-limit", step: "3/5 Ship it" },
      });
      expect(held?.lastActionAt).toBe(progressed?.lastActionAt);
      expect(held?.policy).toEqual(DEFAULT_THREAD_SUPERVISION_POLICY);

      // Once held, further records are rejected until thread.supervision.set releases it.
      const rejected = yield* Effect.flip(
        decideOrchestrationCommand({
          command: {
            type: "thread.supervision.record",
            commandId: CommandId.make("cmd-record-held"),
            threadId: workerId,
            snapshotSequence: sequence - 1,
            action: "resume",
            step: "3/5 Ship it",
          },
          readModel: model,
        }),
      );
      expect(rejected._tag).toBe("OrchestrationCommandInvariantError");
      expect(rejected.message).toContain("already on hold");
    }),
  );

  it.effect("rejects records for unsupervised threads and holds without a reason", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const unsupervised = yield* Effect.flip(
        decideOrchestrationCommand({
          command: {
            type: "thread.supervision.record",
            commandId: CommandId.make("cmd-record-none"),
            threadId: workerId,
            snapshotSequence: 3,
            action: "resume",
            step: null,
          },
          readModel,
        }),
      );
      expect(unsupervised._tag).toBe("OrchestrationCommandInvariantError");
      expect(unsupervised.message).toContain("not under supervision");

      const set = yield* decideOne(setCommand(), readModel);
      if (set?.type !== "thread.supervision.set") return;
      const supervised = yield* projectEvent(readModel, { ...set, sequence: 4 });
      const noReason = yield* Effect.flip(
        decideOrchestrationCommand({
          command: {
            type: "thread.supervision.record",
            commandId: CommandId.make("cmd-record-hold"),
            threadId: workerId,
            snapshotSequence: 4,
            action: "hold",
            step: null,
          },
          readModel: supervised,
        }),
      );
      expect(noReason._tag).toBe("OrchestrationCommandInvariantError");
      expect(noReason.message).toContain("requires a reason");
    }),
  );

  it.effect("clears supervision and is a silent no-op when already clear", () =>
    Effect.gen(function* () {
      const readModel = yield* seedReadModel;
      const set = yield* decideOne(setCommand({ supervisorThreadId: supervisorId }), readModel);
      if (set?.type !== "thread.supervision.set") return;
      const supervised = yield* projectEvent(readModel, { ...set, sequence: 4 });

      const cleared = yield* decideOne(
        {
          type: "thread.supervision.clear",
          commandId: CommandId.make("cmd-clear"),
          threadId: workerId,
        },
        supervised,
      );
      expect(cleared?.type).toBe("thread.supervision.cleared");
      if (cleared?.type !== "thread.supervision.cleared") return;
      const projected = yield* projectEvent(supervised, { ...cleared, sequence: 5 });
      const worker = projected.threads.find((entry) => entry.id === workerId);
      expect(worker?.supervision).toBeNull();
      expect(worker?.updatedAt).toBe(cleared.payload.updatedAt);

      // Clearing again re-emits with the thread's existing updatedAt (projection no-op).
      const again = yield* decideOne(
        {
          type: "thread.supervision.clear",
          commandId: CommandId.make("cmd-clear-2"),
          threadId: workerId,
        },
        projected,
      );
      if (again?.type !== "thread.supervision.cleared") return;
      expect(again.payload.updatedAt).toBe(worker?.updatedAt);
    }),
  );
});
