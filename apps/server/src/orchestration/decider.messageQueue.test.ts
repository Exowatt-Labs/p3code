import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type OrchestrationSessionStatus,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

// Timestamps sit far enough in the past that the settlement policy's
// queued-turn-start grace window never counts the thread as busy.
const createdAt = "2026-08-24T10:00:00.000Z";
const projectId = ProjectId.make("project-queue");
const threadId = ThreadId.make("thread-queue");
const claude = ProviderInstanceId.make("claudeAgent");
const first = MessageId.make("message-first");
const second = MessageId.make("message-second");

let sequence = 0;
const applyAll = (
  readModel: OrchestrationReadModel,
  events: ReadonlyArray<Omit<OrchestrationEvent, "sequence">>,
) =>
  Effect.gen(function* () {
    let model = readModel;
    for (const event of events) {
      model = yield* projectEvent(model, { ...event, sequence: ++sequence } as OrchestrationEvent);
    }
    return model;
  });

const decide = (
  readModel: OrchestrationReadModel,
  command: Parameters<typeof decideOrchestrationCommand>[0]["command"],
) =>
  Effect.gen(function* () {
    const planned = yield* decideOrchestrationCommand({ command, readModel });
    const events = Array.isArray(planned) ? planned : [planned];
    return { events, readModel: yield* applyAll(readModel, events) };
  });

const sessionEvent = (status: OrchestrationSessionStatus, activeTurnId: null = null) =>
  ({
    sequence: 0,
    eventId: EventId.make(`event-session-${status}-${++sequence}`),
    aggregateKind: "thread" as const,
    aggregateId: threadId,
    type: "thread.session-set" as const,
    occurredAt: createdAt,
    commandId: CommandId.make(`command-session-${status}`),
    causationEventId: null,
    correlationId: CommandId.make(`command-session-${status}`),
    metadata: {},
    payload: {
      threadId,
      session: {
        threadId,
        status,
        providerName: "claudeAgent",
        providerInstanceId: claude,
        runtimeMode: "full-access" as const,
        activeTurnId,
        lastError: null,
        updatedAt: createdAt,
      },
    },
  }) satisfies OrchestrationEvent;

const bootstrap = Effect.gen(function* () {
  const withProject = yield* projectEvent(createEmptyReadModel(createdAt), {
    sequence: ++sequence,
    eventId: EventId.make("event-project-created"),
    aggregateKind: "project",
    aggregateId: projectId,
    type: "project.created",
    occurredAt: createdAt,
    commandId: CommandId.make("command-project-created"),
    causationEventId: null,
    correlationId: CommandId.make("command-project-created"),
    metadata: {},
    payload: {
      projectId,
      title: "Project",
      workspaceRoot: "/tmp/project",
      defaultModelSelection: null,
      scripts: [],
      createdAt,
      updatedAt: createdAt,
    },
  });
  return yield* projectEvent(withProject, {
    sequence: ++sequence,
    eventId: EventId.make("event-thread-created"),
    aggregateKind: "thread",
    aggregateId: threadId,
    type: "thread.created",
    occurredAt: createdAt,
    commandId: CommandId.make("command-thread-created"),
    causationEventId: null,
    correlationId: CommandId.make("command-thread-created"),
    metadata: {},
    payload: {
      threadId,
      projectId,
      title: "Claude thread",
      modelSelection: { instanceId: claude, model: "claude-fable-5-1" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt,
      updatedAt: createdAt,
    },
  });
});

const queueMessage = (messageId: MessageId, text: string) =>
  ({
    type: "thread.turn.start" as const,
    commandId: CommandId.make(`command-queue-${messageId}`),
    threadId,
    message: { messageId, role: "user" as const, text, attachments: [] },
    modelSelection: { instanceId: claude, model: "claude-fable-5-1" },
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    deliveryMode: "after-turn" as const,
    createdAt,
  }) as const;

const dispatchQueue = (suffix: string) =>
  ({
    type: "thread.message-queue.advance" as const,
    commandId: CommandId.make(`command-dispatch-${suffix}`),
    threadId,
    action: "dispatch" as const,
  }) as const;

it.layer(NodeServices.layer)("claude message queue", (it) => {
  it.effect("keeps draining the queue after a message was sent with Stop and send", () =>
    Effect.gen(function* () {
      // Replays thread 59edf2a2 (2026-09-18). A mid-turn message is escalated to
      // "interrupt", which pauses the queue so the rest is not flushed into the
      // new turn. Once that message is consumed the queue is empty, the panel
      // that could resume it is gone, and every later message must still go out.
      let readModel = yield* bootstrap;
      readModel = yield* projectEvent(readModel, {
        ...sessionEvent("running"),
        sequence: ++sequence,
      });

      const queued = yield* decide(readModel, queueMessage(first, "can they adapt to screen size"));
      expect(queued.events.map((event) => event.type)).toEqual(["thread.message-queue.updated"]);

      const escalated = yield* decide(queued.readModel, {
        type: "thread.message-queue.update",
        commandId: CommandId.make("command-stop-and-send"),
        threadId,
        expectedRevision: 1,
        update: { action: "send", messageId: first, deliveryMode: "interrupt" },
      });

      const interrupted = yield* decide(escalated.readModel, dispatchQueue("interrupt"));
      expect(interrupted.events.map((event) => event.type)).toContain(
        "thread.turn-start-requested",
      );

      const consumed = yield* decide(interrupted.readModel, {
        type: "thread.message-queue.advance",
        commandId: CommandId.make("command-consumed"),
        threadId,
        action: "consumed",
        messageId: first,
      });
      const drained = consumed.readModel.threads.find((thread) => thread.id === threadId);
      expect(drained?.messageQueue?.entries).toEqual([]);
      // Regression: the queue used to stay paused here, invisibly and forever.
      expect(drained?.messageQueue?.paused).toBe(false);

      // The interrupted turn finishes and the user queues the next message.
      let afterTurn = yield* projectEvent(consumed.readModel, {
        ...sessionEvent("ready"),
        sequence: ++sequence,
      });
      const followUp = yield* decide(afterTurn, queueMessage(second, "remove the github one"));
      afterTurn = followUp.readModel;
      expect(
        afterTurn.threads.find((thread) => thread.id === threadId)?.messageQueue?.entries[0]
          ?.status,
      ).toBe("queued");

      // Past the settlement policy's queued-turn-start grace window, so the
      // interrupted turn counts as finished and the thread is idle.
      yield* TestClock.adjust(Duration.minutes(5));
      const dispatched = yield* decide(afterTurn, dispatchQueue("after-turn"));
      expect(dispatched.events.map((event) => event.type)).toContain("thread.turn-start-requested");
      expect(
        dispatched.events.find((event) => event.type === "thread.turn-start-requested")?.payload,
      ).toMatchObject({ messageId: second });
    }),
  );
});
