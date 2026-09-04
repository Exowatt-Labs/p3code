// Exowatt distro: handlers for the Command Center relay toolkit.
//
// Every mutation is one existing orchestration command stamped with the
// calling thread as `origin`, so the UI can attribute forwarded turns and new
// threads to the relay. `thread_listen` is the push half of "push, not poll":
// it parks on the engine's domain-event stream and returns only when the
// watched thread reaches a milestone, so a listener subagent stays attached
// instead of narrating progress.
import {
  type CommandCenterCreateThreadInput,
  type CommandCenterCreateThreadResult,
  type CommandCenterForwardInput,
  type CommandCenterForwardResult,
  type CommandCenterListenInput,
  type CommandCenterListenResult,
  type CommandCenterMilestone,
  type CommandCenterMutationResult,
  type CommandCenterRespondInput,
  type CommandCenterSuperviseInput,
  type CommandCenterThreadState,
  type CommandCenterThreadStatus,
  type CommandCenterThreadTargetInput,
  CommandCenterToolError,
  type CommandCenterToolName,
  CommandId,
  EXOWATT_COMMAND_CENTER_MCP_CAPABILITY,
  MessageId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as OrchestrationEngine from "../../../orchestration/Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { CommandCenterToolkit } from "./tools.ts";

/** Longest a single `thread_listen` call parks before returning `timeout`. */
export const COMMAND_CENTER_LISTEN_MAX_MS = 10 * 60 * 1_000;
/** Re-read the shell at least this often even when no event arrives. */
const LISTEN_SAFETY_POLL_MS = 30_000;
/** How long to wait for the projection to catch up to an observed event. */
const PROJECTION_CATCH_UP_MS = 2_000;
const PROJECTION_CATCH_UP_STEP_MS = 25;
const MAX_DERIVED_TITLE_LENGTH = 80;

type Deps =
  | McpInvocationContext.McpInvocationContext
  | OrchestrationEngine.OrchestrationEngineService
  | ProjectionSnapshotQuery.ProjectionSnapshotQuery;

/**
 * Where a thread stands from the relay's point of view. Pure, so the tests and
 * `thread_listen` share one definition of "milestone".
 */
export function commandCenterThreadState(
  shell: OrchestrationThreadShell,
): CommandCenterThreadState {
  if (shell.archivedAt !== null) return "archived";
  if (shell.supervision?.hold != null) return "failed";
  if (shell.hasPendingApprovals || shell.hasPendingUserInput || shell.hasActionableProposedPlan) {
    return "needs-you";
  }
  const session = shell.session;
  if (
    shell.latestTurn?.state === "running" ||
    session?.status === "running" ||
    session?.status === "starting"
  ) {
    return "running";
  }
  if (shell.latestTurn?.state === "error" || session?.status === "error") return "failed";
  if (shell.latestTurn?.state === "completed") return "finished";
  return "idle";
}

export function commandCenterThreadStatus(
  shell: OrchestrationThreadShell,
): CommandCenterThreadStatus {
  return {
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    state: commandCenterThreadState(shell),
    latestTurn: shell.latestTurn,
    sessionStatus: shell.session?.status ?? null,
    sessionError: shell.session?.lastError ?? null,
    hasPendingApprovals: shell.hasPendingApprovals,
    hasPendingUserInput: shell.hasPendingUserInput,
    hasActionableProposedPlan: shell.hasActionableProposedPlan,
    supervision: shell.supervision ?? null,
    updatedAt: shell.updatedAt,
  };
}

/** A listener returns on these; `running`/`idle` keep it attached. */
export function commandCenterMilestone(
  state: CommandCenterThreadState,
): Exclude<CommandCenterMilestone, "timeout"> | null {
  switch (state) {
    case "finished":
    case "archived":
      return "finished";
    case "needs-you":
      return "needs-you";
    case "failed":
      return "failed";
    case "running":
    case "idle":
      return null;
  }
}

/** First line of the request, trimmed to a sidebar-sized title. */
export function deriveThreadTitle(text: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine === undefined) return "New thread";
  if (firstLine.length <= MAX_DERIVED_TITLE_LENGTH) return firstLine;
  return `${firstLine.slice(0, MAX_DERIVED_TITLE_LENGTH - 1).trimEnd()}…`;
}

function eventThreadId(event: OrchestrationEvent): string | null {
  return event.aggregateKind === "thread" ? event.aggregateId : null;
}

const toolError = (tool: CommandCenterToolName, threadId: ThreadId | null, detail: string) =>
  new CommandCenterToolError({ tool, threadId, detail });

const requireCapability = (tool: CommandCenterToolName) =>
  Effect.gen(function* () {
    const invocation = yield* McpInvocationContext.McpInvocationContext;
    if (!invocation.capabilities.has(EXOWATT_COMMAND_CENTER_MCP_CAPABILITY)) {
      return yield* toolError(
        tool,
        null,
        `MCP credential does not grant the ${EXOWATT_COMMAND_CENTER_MCP_CAPABILITY} capability.`,
      );
    }
    return invocation;
  });

const readShell = (tool: CommandCenterToolName, threadId: ThreadId) =>
  Effect.gen(function* () {
    const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
    const shell = yield* snapshots
      .getThreadShellById(threadId)
      .pipe(Effect.mapError((cause) => toolError(tool, threadId, cause.message)));
    if (Option.isNone(shell)) {
      return yield* toolError(tool, threadId, "thread not found or archived");
    }
    return shell.value;
  });

const dispatch = (tool: CommandCenterToolName, threadId: ThreadId, command: OrchestrationCommand) =>
  Effect.gen(function* () {
    const engine = yield* OrchestrationEngine.OrchestrationEngineService;
    return yield* engine
      .dispatch(command)
      .pipe(Effect.mapError((cause) => toolError(tool, threadId, cause.message)));
  });

const newCommandId = (tag: string) =>
  Effect.sync(() => CommandId.make(`server:command-center-${tag}:${NodeCrypto.randomUUID()}`));

const newId = <A>(make: (uuid: string) => A) => Effect.sync(() => make(NodeCrypto.randomUUID()));

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const threadStatus = Effect.fn("CommandCenterToolkit.thread_status")(function* (
  input: CommandCenterThreadTargetInput,
): Effect.fn.Return<CommandCenterThreadStatus, CommandCenterToolError, Deps> {
  yield* requireCapability("thread_status");
  return commandCenterThreadStatus(yield* readShell("thread_status", input.threadId));
});

const threadForward = Effect.fn("CommandCenterToolkit.thread_forward")(function* (
  input: CommandCenterForwardInput,
): Effect.fn.Return<CommandCenterForwardResult, CommandCenterToolError, Deps> {
  const invocation = yield* requireCapability("thread_forward");
  if (input.threadId === invocation.threadId) {
    return yield* toolError(
      "thread_forward",
      input.threadId,
      "a thread cannot forward a message to itself",
    );
  }
  const target = yield* readShell("thread_forward", input.threadId);
  const messageId = yield* newId(MessageId.make);
  const { sequence } = yield* dispatch("thread_forward", input.threadId, {
    type: "thread.turn.start",
    commandId: yield* newCommandId("forward"),
    threadId: input.threadId,
    message: { messageId, role: "user", text: input.text, attachments: [] },
    runtimeMode: target.runtimeMode,
    interactionMode: target.interactionMode,
    origin: { threadId: invocation.threadId },
    createdAt: yield* nowIso,
  });
  return { threadId: input.threadId, messageId, sequence };
});

const threadCreate = Effect.fn("CommandCenterToolkit.thread_create")(function* (
  input: CommandCenterCreateThreadInput,
): Effect.fn.Return<CommandCenterCreateThreadResult, CommandCenterToolError, Deps> {
  const invocation = yield* requireCapability("thread_create");
  const caller = yield* readShell("thread_create", invocation.threadId);
  const projectId = input.projectId ?? caller.projectId;
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const project = yield* snapshots
    .getProjectShellById(projectId)
    .pipe(Effect.mapError((cause) => toolError("thread_create", null, cause.message)));
  if (Option.isNone(project)) {
    return yield* toolError("thread_create", null, `project ${projectId} not found`);
  }
  // New worker threads get the project's default model, not the relay's own
  // (the relay runs a small, thinking-off model that should never plan).
  const modelSelection = project.value.defaultModelSelection ?? caller.modelSelection;
  const threadId = yield* newId(ThreadId.make);
  const messageId = yield* newId(MessageId.make);
  const title = input.title ?? deriveThreadTitle(input.text);
  const createdAt = yield* nowIso;
  // `thread.turn.start.bootstrap` is expanded by the WebSocket layer, not the
  // engine, so a direct engine dispatch has to issue the two commands itself:
  // create the thread (stamped with the relay as origin), then start its
  // first turn. The id is fresh, so there is no prior incarnation to drain.
  const origin = { threadId: invocation.threadId };
  yield* dispatch("thread_create", threadId, {
    type: "thread.create",
    commandId: yield* newCommandId("create-thread"),
    threadId,
    projectId,
    title,
    modelSelection,
    runtimeMode: caller.runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    origin,
    createdAt,
  });
  const { sequence } = yield* dispatch("thread_create", threadId, {
    type: "thread.turn.start",
    commandId: yield* newCommandId("create-turn"),
    threadId,
    message: { messageId, role: "user", text: input.text, attachments: [] },
    modelSelection,
    runtimeMode: caller.runtimeMode,
    interactionMode: "default",
    origin,
    createdAt,
  });
  return { threadId, title, messageId, sequence };
});

const threadRespond = Effect.fn("CommandCenterToolkit.thread_respond")(function* (
  input: CommandCenterRespondInput,
): Effect.fn.Return<CommandCenterMutationResult, CommandCenterToolError, Deps> {
  yield* requireCapability("thread_respond");
  yield* readShell("thread_respond", input.threadId);
  if (input.decision !== undefined && input.answers !== undefined) {
    return yield* toolError(
      "thread_respond",
      input.threadId,
      "pass either decision (approval) or answers (question), not both",
    );
  }
  const command: OrchestrationCommand | null =
    input.decision !== undefined
      ? {
          type: "thread.approval.respond",
          commandId: yield* newCommandId("approval"),
          threadId: input.threadId,
          requestId: input.requestId,
          decision: input.decision,
          createdAt: yield* nowIso,
        }
      : input.answers !== undefined
        ? {
            type: "thread.user-input.respond",
            commandId: yield* newCommandId("user-input"),
            threadId: input.threadId,
            requestId: input.requestId,
            answers: input.answers,
            createdAt: yield* nowIso,
          }
        : null;
  if (command === null) {
    return yield* toolError(
      "thread_respond",
      input.threadId,
      "pass decision (approval) or answers (question)",
    );
  }
  const { sequence } = yield* dispatch("thread_respond", input.threadId, command);
  return { threadId: input.threadId, sequence };
});

const threadSupervise = Effect.fn("CommandCenterToolkit.thread_supervise")(function* (
  input: CommandCenterSuperviseInput,
): Effect.fn.Return<CommandCenterMutationResult, CommandCenterToolError, Deps> {
  const invocation = yield* requireCapability("thread_supervise");
  if (input.threadId === invocation.threadId) {
    return yield* toolError("thread_supervise", input.threadId, "a thread cannot supervise itself");
  }
  yield* readShell("thread_supervise", input.threadId);
  const { sequence } = yield* dispatch("thread_supervise", input.threadId, {
    type: "thread.supervision.set",
    commandId: yield* newCommandId("supervise"),
    threadId: input.threadId,
    supervisorThreadId: invocation.threadId,
    ...(input.policy === undefined ? {} : { policy: input.policy }),
  });
  return { threadId: input.threadId, sequence };
});

const threadRelease = Effect.fn("CommandCenterToolkit.thread_release")(function* (
  input: CommandCenterThreadTargetInput,
): Effect.fn.Return<CommandCenterMutationResult, CommandCenterToolError, Deps> {
  const invocation = yield* requireCapability("thread_release");
  const shell = yield* readShell("thread_release", input.threadId);
  if (shell.supervision == null) {
    return yield* toolError("thread_release", input.threadId, "thread is not supervised");
  }
  // `thread.supervision.set` resets counters and clears the hold; re-sending
  // the current policy keeps everything else as it was.
  const { sequence } = yield* dispatch("thread_release", input.threadId, {
    type: "thread.supervision.set",
    commandId: yield* newCommandId("release"),
    threadId: input.threadId,
    supervisorThreadId: shell.supervision.supervisorThreadId ?? invocation.threadId,
    policy: shell.supervision.policy,
  });
  return { threadId: input.threadId, sequence };
});

const threadUnsupervise = Effect.fn("CommandCenterToolkit.thread_unsupervise")(function* (
  input: CommandCenterThreadTargetInput,
): Effect.fn.Return<CommandCenterMutationResult, CommandCenterToolError, Deps> {
  yield* requireCapability("thread_unsupervise");
  yield* readShell("thread_unsupervise", input.threadId);
  const { sequence } = yield* dispatch("thread_unsupervise", input.threadId, {
    type: "thread.supervision.clear",
    commandId: yield* newCommandId("unsupervise"),
    threadId: input.threadId,
  });
  return { threadId: input.threadId, sequence };
});

/** Wait (bounded) until the projection reflects at least `sequence`. */
const awaitProjection = (sequence: number) =>
  Effect.gen(function* () {
    const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
    const deadline = (yield* Clock.currentTimeMillis) + PROJECTION_CATCH_UP_MS;
    while (true) {
      const projected = yield* snapshots.getSnapshotSequence().pipe(
        Effect.map((result) => result.snapshotSequence),
        Effect.mapError((cause) => toolError("thread_listen", null, cause.message)),
      );
      if (projected >= sequence) return;
      if ((yield* Clock.currentTimeMillis) >= deadline) return;
      yield* Effect.sleep(PROJECTION_CATCH_UP_STEP_MS);
    }
  });

const threadListen = Effect.fn("CommandCenterToolkit.thread_listen")(function* (
  input: CommandCenterListenInput,
): Effect.fn.Return<CommandCenterListenResult, CommandCenterToolError, Deps> {
  yield* requireCapability("thread_listen");
  const engine = yield* OrchestrationEngine.OrchestrationEngineService;
  const timeoutMs = Math.min(
    input.timeoutMs ?? COMMAND_CENTER_LISTEN_MAX_MS,
    COMMAND_CENTER_LISTEN_MAX_MS,
  );
  const startedAt = yield* Clock.currentTimeMillis;
  const deadline = startedAt + timeoutMs;

  return yield* Effect.scoped(
    Effect.gen(function* () {
      // Subscribe before the first read so an event that lands while we are
      // reading the shell is buffered rather than lost (same shape as the
      // shell live stream in ws.ts).
      const events = yield* Queue.unbounded<OrchestrationEvent>();
      yield* Effect.forkScoped(
        engine.streamDomainEvents.pipe(
          Stream.filter((event) => eventThreadId(event) === input.threadId),
          Stream.runForEach((event) => Queue.offer(events, event)),
        ),
        { startImmediately: true },
      );

      while (true) {
        const shell = yield* readShell("thread_listen", input.threadId);
        const status = commandCenterThreadStatus(shell);
        const milestone = commandCenterMilestone(status.state);
        const now = yield* Clock.currentTimeMillis;
        if (milestone !== null) {
          return { threadId: input.threadId, milestone, status, waitedMs: now - startedAt };
        }
        const remaining = deadline - now;
        if (remaining <= 0) {
          return {
            threadId: input.threadId,
            milestone: "timeout" as const,
            status,
            waitedMs: now - startedAt,
          };
        }
        const next = yield* Queue.take(events).pipe(
          Effect.timeoutOption(Math.min(remaining, LISTEN_SAFETY_POLL_MS)),
        );
        if (Option.isSome(next)) {
          yield* awaitProjection(next.value.sequence);
        }
      }
    }),
  );
});

export const commandCenterHandlers = {
  thread_status: threadStatus,
  thread_forward: threadForward,
  thread_create: threadCreate,
  thread_respond: threadRespond,
  thread_supervise: threadSupervise,
  thread_release: threadRelease,
  thread_unsupervise: threadUnsupervise,
  thread_listen: threadListen,
} satisfies Parameters<typeof CommandCenterToolkit.toLayer>[0];

export const CommandCenterToolkitHandlersLive = CommandCenterToolkit.toLayer(commandCenterHandlers);
