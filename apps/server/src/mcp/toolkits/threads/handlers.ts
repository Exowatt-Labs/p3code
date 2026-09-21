// Exowatt distro: handlers for the Threads coordination toolkit.
//
// Every mutation is one existing orchestration command stamped with the
// calling thread as `origin`, so the UI can attribute forwarded turns and new
// threads to the originating thread. `thread_listen` is the push half of "push, not poll":
// it parks on the engine's domain-event stream and returns only when the
// watched thread reaches a milestone, so a listener subagent stays attached
// instead of narrating progress.
import {
  ApprovalRequestId,
  type ThreadsArtifactsInput,
  type ThreadsArtifactsResult,
  type ThreadsCreateProjectInput,
  type ThreadsCreateProjectResult,
  type ThreadsCreateThreadInput,
  type ThreadsCreateThreadResult,
  type ThreadsDeleteProjectInput,
  type ThreadsDeleteThreadInput,
  type ThreadsDiffInput,
  type ThreadsDiffResult,
  type ThreadsForwardInput,
  type ThreadsForwardResult,
  type ThreadsInterruptInput,
  type ThreadsListenInput,
  type ThreadsListenResult,
  type ThreadsMilestone,
  type ThreadsMutationResult,
  type ThreadsPendingRequest,
  type ThreadsPinInput,
  type ThreadsPinReorderInput,
  type ThreadsProjectListResult,
  type ThreadsProjectMutationResult,
  type ThreadsRespondInput,
  type ThreadsRevertInput,
  type ThreadsSearchInput,
  type ThreadsSearchResult,
  type ThreadsSnoozeInput,
  type ThreadsSummariesInput,
  type ThreadsSummariesResult,
  type ThreadsSummariesToolResult,
  type ThreadsSuperviseInput,
  type ThreadsTaskCompletion,
  type ThreadsThreadDetail,
  type ThreadsThreadListInput,
  type ThreadsThreadListResult,
  type ThreadsThreadState,
  type ThreadsThreadStatus,
  type ThreadsThreadSummary,
  type ThreadsThreadTargetInput,
  ThreadsToolError,
  type ThreadsToolName,
  type ThreadsTranscriptInput,
  type ThreadsTranscriptResult,
  type ThreadsUpdateInput,
  type ThreadsUpdateProjectInput,
  type ThreadsWorkLogEntry,
  type ThreadsWorkLogPayload,
  type ThreadsWorkspaceState,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  EventId,
  EXOWATT_THREADS_ACTIVITY_KINDS,
  EXOWATT_THREADS_MCP_CAPABILITY,
  type ExowattThreadsActivityKind,
  MessageId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationThreadDetailWindow,
  type OrchestrationThreadShell,
  ProjectId,
  ThreadId,
  type TurnId,
  type OrchestrationThreadActivity,
  type ProviderUserInputAnswers,
} from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as CheckpointDiffQuery from "../../../checkpointing/CheckpointDiffQuery.ts";
import * as OrchestrationEngine from "../../../orchestration/Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { startThreadWithMessage } from "../../../orchestration/StartThreadWithMessage.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { groupThreadArtifacts } from "@t3tools/shared/threadArtifacts";
import { ThreadsToolkit } from "./tools.ts";

/** Longest a single `thread_listen` call parks before returning `timeout`. */
export const THREADS_LISTEN_MAX_MS = 10 * 60 * 1_000;
/** @deprecated Use THREADS_LISTEN_MAX_MS. */
export const COMMAND_CENTER_LISTEN_MAX_MS = THREADS_LISTEN_MAX_MS;
/** Re-read the shell at least this often even when no event arrives. */
const LISTEN_SAFETY_POLL_MS = 30_000;
/** How long to wait for the projection to catch up to an observed event. */
const PROJECTION_CATCH_UP_MS = 2_000;
const PROJECTION_CATCH_UP_STEP_MS = 25;
const MAX_DERIVED_TITLE_LENGTH = 80;
const DEFAULT_LIST_LIMIT = 50;
const DEFAULT_TRANSCRIPT_TURNS = 10;
const DEFAULT_SUMMARY_LIMIT = 20;
const DEFAULT_MAX_CHARS = 4_000;
/** Diffs are code, not prose: a bigger budget, still bounded. */
const DEFAULT_DIFF_MAX_CHARS = 20_000;
const ACTIVE_THREAD_STATES: ReadonlyArray<ThreadsThreadState> = [
  "running",
  "needs-you",
  "failed",
  "finished",
  "idle",
];

type Deps =
  | McpInvocationContext.McpInvocationContext
  | OrchestrationEngine.OrchestrationEngineService
  | ProjectionSnapshotQuery.ProjectionSnapshotQuery
  | CheckpointDiffQuery.CheckpointDiffQuery
  | WorkspacePaths.WorkspacePaths;

/**
 * Where a thread stands from an agent's point of view. Pure, so the tests and
 * `thread_listen` share one definition of "milestone".
 */
export function threadsThreadState(shell: OrchestrationThreadShell): ThreadsThreadState {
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

/**
 * Whether the thread sits on the sidebar's settled shelf. One definition,
 * shared by the summary projection and `thread_list`'s `includeSettled`
 * filter: an explicit settle wins, an explicit un-settle ("active") wins over
 * a stale stamp, and otherwise a `settledAt` stamp settles the thread.
 */
export function threadsThreadSettled(
  shell: Pick<OrchestrationThreadShell, "settledOverride" | "settledAt">,
): boolean {
  if (shell.settledOverride === "settled") return true;
  return (shell.settledAt ?? null) !== null && shell.settledOverride !== "active";
}

export function threadsThreadSummary(shell: OrchestrationThreadShell): ThreadsThreadSummary {
  return {
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    state: threadsThreadState(shell),
    latestTurn: shell.latestTurn,
    sessionStatus: shell.session?.status ?? null,
    sessionError: shell.session?.lastError ?? null,
    hasPendingApprovals: shell.hasPendingApprovals,
    hasPendingUserInput: shell.hasPendingUserInput,
    hasActionableProposedPlan: shell.hasActionableProposedPlan,
    supervision: shell.supervision ?? null,
    settled: threadsThreadSettled(shell),
    settledAt: shell.settledAt ?? null,
    settledOverride: shell.settledOverride ?? null,
    updatedAt: shell.updatedAt,
  };
}

export function threadsThreadStatus(
  shell: OrchestrationThreadShell,
  pendingRequests: ReadonlyArray<ThreadsPendingRequest> = [],
  latestWorkspaceState: ThreadsWorkspaceState | null = null,
): ThreadsThreadStatus {
  return { ...threadsThreadSummary(shell), pendingRequests, latestWorkspaceState };
}

/**
 * The whole shell as the thread header and sidebar row see it. `pinned`,
 * `settled` and `archived` are the derived booleans the UI actually renders,
 * not the raw stamps and overrides behind them.
 */
export function threadsThreadDetail(
  shell: OrchestrationThreadShell,
  pendingRequests: ReadonlyArray<ThreadsPendingRequest> = [],
): ThreadsThreadDetail {
  return {
    ...threadsThreadStatus(shell, pendingRequests),
    modelSelection: shell.modelSelection,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
    branch: shell.branch,
    worktreePath: shell.worktreePath,
    linkedPullRequest: shell.linkedPullRequest ?? null,
    pinned: (shell.pinnedAt ?? null) !== null,
    pinOrderKey: shell.pinOrderKey ?? null,
    snoozedUntil: shell.snoozedUntil ?? null,
    archived: shell.archivedAt !== null,
    icon: shell.icon ?? null,
    origin: shell.origin ?? null,
    createdAt: shell.createdAt,
  };
}

/** Bound a message or digest so one long transcript cannot swamp the caller's context. */
export function truncateText(
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  return text.length <= maxChars
    ? { text, truncated: false }
    : { text: `${text.slice(0, maxChars).trimEnd()}…`, truncated: true };
}

const TASK_COMPLETION_STATUSES: ReadonlyArray<ThreadsTaskCompletion["status"]> = [
  "completed",
  "failed",
  "stopped",
];

/**
 * The digests a thread's subagents and workflows reported when they finished,
 * newest first. `resultOrigin` is `subagent-results` when the digest is the
 * provider's own result report rather than a progress line.
 */
export function threadsTaskCompletions(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  options: { readonly limit: number; readonly maxChars: number },
): ReadonlyArray<ThreadsTaskCompletion> {
  return newestFirst(activities)
    .filter((activity) => activity.kind === "task.completed")
    .slice(0, options.limit)
    .map((activity) => {
      const payload = asRecord(activity.payload) ?? {};
      const status = TASK_COMPLETION_STATUSES.find((candidate) => candidate === payload.status);
      const summary = nonEmptyString(payload.summary) ?? nonEmptyString(payload.detail);
      return {
        taskId: nonEmptyString(payload.taskId) ?? activity.id,
        status: status ?? "completed",
        title: nonEmptyString(payload.title),
        summary: summary === null ? null : truncateText(summary, options.maxChars).text,
        resultOrigin: payload.resultOrigin === "subagent-results" ? "subagent-results" : null,
        agentKind: nonEmptyString(payload.agentKind),
        turnId: activity.turnId,
        createdAt: activity.createdAt,
      };
    });
}

/** The work log this thread left (see `logWork`), newest first. */
export function threadsWorkLog(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  limit: number,
): ReadonlyArray<ThreadsWorkLogEntry> {
  return newestFirst(activities)
    .filter((activity) => activity.kind.startsWith("command-center."))
    .slice(0, limit)
    .map((activity) => {
      const payload = asRecord(activity.payload) ?? {};
      const targetThreadId = nonEmptyString(payload.targetThreadId);
      return {
        kind: activity.kind,
        summary: activity.summary,
        targetThreadId: targetThreadId === null ? null : ThreadId.make(targetThreadId),
        targetTitle: nonEmptyString(payload.targetTitle),
        outcome: nonEmptyString(payload.outcome),
        createdAt: activity.createdAt,
      };
    });
}

function newestFirst(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<OrchestrationThreadActivity> {
  return [...activities].toSorted(
    (left, right) =>
      right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id),
  );
}

const WORKSPACE_STATE_ACTIVITY_KIND = "workspace-state.recorded";
function compareActivitiesByOrder(
  left: OrchestrationThreadActivity,
  right: OrchestrationThreadActivity,
): number {
  if (
    left.sequence !== undefined &&
    right.sequence !== undefined &&
    left.sequence !== right.sequence
  ) {
    return left.sequence - right.sequence;
  }
  if (left.sequence !== undefined && right.sequence === undefined) return 1;
  if (left.sequence === undefined && right.sequence !== undefined) return -1;
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

function threadsLatestWorkspaceState(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | null,
): ThreadsWorkspaceState | null {
  if (latestTurnId === null) return null;
  const ordered = [...activities].toSorted(compareActivitiesByOrder);
  const activity = ordered.findLast(
    (entry) => entry.kind === WORKSPACE_STATE_ACTIVITY_KIND && entry.turnId === latestTurnId,
  );
  const payload = activity ? asRecord(activity.payload) : null;
  const endState = nonEmptyString(payload?.endState);
  const recordedAt = nonEmptyString(payload?.recordedAt);
  if (
    !endState ||
    !recordedAt ||
    !["complete", "awaiting-human", "mid-work", "blocked-approval"].includes(endState)
  ) {
    return null;
  }
  return {
    endState: endState as ThreadsWorkspaceState["endState"],
    question: nonEmptyString(payload?.question),
    openItems: Array.isArray(payload?.openItems)
      ? payload.openItems.flatMap((item) =>
          typeof item === "string" && item.trim() ? [item.trim()] : [],
        )
      : [],
    feadsEpic: nonEmptyString(payload?.feadsEpic),
    recordedAt,
  };
}

const PENDING_REQUEST_ACTIVITY_KINDS: ReadonlyArray<string> = [
  "approval.requested",
  "approval.resolved",
  "provider.approval.respond.failed",
  "user-input.requested",
  "user-input.resolved",
  "provider.user-input.respond.failed",
  WORKSPACE_STATE_ACTIVITY_KIND,
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * The approvals and questions a thread is still waiting on, in the words it
 * used. Mirrors the client's derivation: a `*.requested` opens a request, the
 * matching `*.resolved` (or a respond failure that names the request as
 * stale/unknown) closes it. Order is the order asked.
 */
export function threadsPendingRequests(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<ThreadsPendingRequest> {
  const open = new Map<string, ThreadsPendingRequest>();
  const passiveUserInputIds = new Set(
    activities.flatMap((activity) => {
      if (activity.kind !== WORKSPACE_STATE_ACTIVITY_KIND) return [];
      const requestId = nonEmptyString(asRecord(activity.payload)?.requestId);
      return requestId ? [requestId] : [];
    }),
  );
  const ordered = [...activities].toSorted(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  );
  for (const activity of ordered) {
    const payload = asRecord(activity.payload);
    const requestId = nonEmptyString(payload?.requestId);
    if (payload === null || requestId === null) continue;
    switch (activity.kind) {
      case "approval.requested": {
        const options = Array.isArray(payload.options)
          ? payload.options.flatMap((option) => {
              const record = asRecord(option);
              const label = nonEmptyString(record?.label) ?? nonEmptyString(record?.id);
              return label ? [label] : [];
            })
          : [];
        open.set(requestId, {
          requestId: ApprovalRequestId.make(requestId),
          kind: "approval",
          prompt:
            nonEmptyString(payload.detail) ??
            nonEmptyString(payload.appName) ??
            nonEmptyString(activity.summary) ??
            "Approval requested",
          options,
          questionIds: [],
        });
        break;
      }
      case "user-input.requested": {
        if (passiveUserInputIds.has(requestId)) break;
        const questions = Array.isArray(payload.questions)
          ? payload.questions.flatMap((question) => {
              const record = asRecord(question);
              const id = nonEmptyString(record?.id);
              const text = nonEmptyString(record?.question) ?? nonEmptyString(record?.header);
              return record && id && text ? [{ id, text, options: record.options }] : [];
            })
          : [];
        const options = questions.flatMap((question) =>
          Array.isArray(question.options)
            ? question.options.flatMap((option) => {
                const label = nonEmptyString(asRecord(option)?.label);
                return label ? [label] : [];
              })
            : [],
        );
        open.set(requestId, {
          requestId: ApprovalRequestId.make(requestId),
          kind: "question",
          prompt:
            questions.length > 0
              ? questions.map((question) => question.text).join("\n")
              : (nonEmptyString(activity.summary) ?? "Question asked"),
          options,
          questionIds: questions.map((question) => question.id),
        });
        break;
      }
      case "approval.resolved":
      case "user-input.resolved":
        open.delete(requestId);
        break;
      case "provider.approval.respond.failed":
      case "provider.user-input.respond.failed": {
        const detail = nonEmptyString(payload.detail)?.toLowerCase() ?? "";
        if (detail.includes("stale pending") || detail.includes("unknown pending")) {
          open.delete(requestId);
        }
        break;
      }
      default:
        break;
    }
  }
  return [...open.values()];
}

/**
 * Re-key an agent's answers onto the question ids the thread actually used.
 * Providers use free-form ids (Claude uses the question text), and a coordinator
 * may key by a word like `fruit`. Ids that already
 * match pass through; an unknown key lands on the header it names, or on the
 * only question when there is just one.
 */
export function threadsNormalizeAnswers(
  answers: ProviderUserInputAnswers,
  request: ThreadsPendingRequest,
): ProviderUserInputAnswers {
  const ids = request.questionIds;
  if (ids.length === 0) return answers;
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (ids.includes(key)) {
      normalized[key] = value;
      continue;
    }
    const byName = ids.find((id) => id.toLowerCase() === key.toLowerCase());
    const target = byName ?? (ids.length === 1 ? ids[0] : undefined);
    normalized[target ?? key] = value;
  }
  return normalized;
}

/** A listener returns on these; `running`/`idle` keep it attached. */
export function threadsMilestone(
  state: ThreadsThreadState,
): Exclude<ThreadsMilestone, "timeout"> | null {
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

/**
 * The one line a listener reports: the milestone first, then the thread, then
 * only what the user needs to act on.
 */
export function threadsListenSummary(
  milestone: ThreadsMilestone,
  status: ThreadsThreadStatus,
): string {
  const head = `${milestone} — "${status.title}"`;
  switch (milestone) {
    case "needs-you": {
      const waiting = status.hasPendingApprovals
        ? "waiting for an approval"
        : status.hasPendingUserInput
          ? "waiting for an answer"
          : "has a plan to review";
      const asked = status.pendingRequests
        .map((request) =>
          request.options.length > 0
            ? `${request.prompt} (${request.options.join(" / ")})`
            : request.prompt,
        )
        .join("; ");
      return asked.length > 0 ? `${head}: ${waiting} — ${asked}` : `${head}: ${waiting}`;
    }
    case "failed":
      return status.supervision?.hold
        ? `${head}: held after repeated failures — ${status.supervision.hold.reason}`
        : status.sessionError
          ? `${head}: ${status.sessionError}`
          : `${head}: the last turn ended in an error`;
    case "timeout":
      return `${head}: still ${status.state}, no milestone yet`;
    case "finished":
      return head;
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

const toolError = (tool: ThreadsToolName, threadId: ThreadId | null, detail: string) =>
  new ThreadsToolError({ tool, threadId, detail });

/**
 * `origin` for commands issued on behalf of the caller: the originating thread
 * when there is one. An environment bearer session has no thread to point at, so
 * its threads and turns read as created by hand.
 */
const callerOrigin = (
  invocation: McpInvocationContext.McpInvocationScope,
): { readonly origin?: { readonly threadId: ThreadId } } =>
  invocation.principal !== "environment-session"
    ? { origin: { threadId: invocation.threadId } }
    : {};

const requireCapability = (tool: ThreadsToolName) =>
  Effect.gen(function* () {
    const invocation = yield* McpInvocationContext.McpInvocationContext;
    if (!invocation.capabilities.has(EXOWATT_THREADS_MCP_CAPABILITY)) {
      return yield* toolError(
        tool,
        null,
        `MCP credential does not grant the ${EXOWATT_THREADS_MCP_CAPABILITY} capability.`,
      );
    }
    return invocation;
  });

/**
 * `confirm: true` is a schema literal, so it cannot be omitted — this guards
 * the value a hand-built JSON payload could still get wrong.
 */
const requireConfirmed = (tool: ThreadsToolName, threadId: ThreadId | null, confirm: boolean) =>
  confirm === true
    ? Effect.void
    : toolError(tool, threadId, "pass confirm: true to carry out this irreversible action");

const readShell = (tool: ThreadsToolName, threadId: ThreadId) =>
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

/**
 * The thread's open approvals and questions. The detail read is filtered to
 * request activities and skipped entirely unless the shell says something is
 * pending, so `thread_listen`'s poll stays cheap.
 */
const readPendingRequests = (tool: ThreadsToolName, shell: OrchestrationThreadShell) =>
  Effect.gen(function* () {
    if (!shell.hasPendingApprovals && !shell.hasPendingUserInput) {
      return [] as ReadonlyArray<ThreadsPendingRequest>;
    }
    const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
    const detail = yield* snapshots
      .getThreadDetailById(shell.id, { activityKinds: PENDING_REQUEST_ACTIVITY_KINDS })
      .pipe(Effect.mapError((cause) => toolError(tool, shell.id, cause.message)));
    return Option.isSome(detail)
      ? threadsPendingRequests(detail.value.activities)
      : ([] as ReadonlyArray<ThreadsPendingRequest>);
  });

/** Status with the thread's open approvals and questions attached. */
const readStatus = (tool: ThreadsToolName, threadId: ThreadId) =>
  Effect.gen(function* () {
    const shell = yield* readShell(tool, threadId);
    const pendingRequests = yield* readPendingRequests(tool, shell);
    const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
    const detail = yield* snapshots
      .getThreadDetailById(threadId, {
        activityKinds: [WORKSPACE_STATE_ACTIVITY_KIND],
      })
      .pipe(Effect.mapError((cause) => toolError(tool, threadId, cause.message)));
    return threadsThreadStatus(
      shell,
      pendingRequests,
      Option.isSome(detail)
        ? threadsLatestWorkspaceState(detail.value.activities, shell.latestTurn?.turnId ?? null)
        : null,
    );
  });

const dispatch = (
  tool: ThreadsToolName,
  // null for the project tools, whose failures name the project in `detail`.
  threadId: ThreadId | null,
  command: OrchestrationCommand,
) =>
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

/** The one-line summary of a work-log row, as the chat shows it. */
export function threadsWorkLogSummary(
  kind: ExowattThreadsActivityKind,
  payload: ThreadsWorkLogPayload,
): string {
  const title = `"${payload.targetTitle}"`;
  switch (kind) {
    case "command-center.dispatched":
      return `Dispatched ${title}`;
    case "command-center.forwarded":
      return `Forwarded to ${title}`;
    case "command-center.responded":
      return payload.requestKind === "approval"
        ? `Relayed an approval decision to ${title}`
        : `Relayed an answer to ${title}`;
    case "command-center.supervising":
      return `Keeping ${title} alive`;
    case "command-center.released":
      return `Released the hold on ${title}`;
    case "command-center.unsupervised":
      return `Stopped keeping ${title} alive`;
    case "command-center.listen.started":
      return `Listening to ${title}`;
    case "command-center.listen.ended":
      return payload.outcome === "timeout"
        ? `Still listening to ${title}`
        : payload.outcome === "interrupted"
          ? `Stopped listening to ${title}`
          : `${title} reached ${payload.outcome ?? "a milestone"}`;
  }
}

/**
 * Leave a work-log activity on the originating thread. Best effort: the tool's own
 * command already succeeded, so a failure here is logged and swallowed rather
 * than reported back to the caller as if its request had failed. A caller with
 * no thread (an environment bearer session) has nowhere to log; skipped.
 */
const logWork = (
  kind: ExowattThreadsActivityKind,
  payload: ThreadsWorkLogPayload,
  options: { readonly tone?: "info" | "error" } = {},
) =>
  Effect.gen(function* () {
    const invocation = yield* McpInvocationContext.McpInvocationContext;
    if (invocation.principal === "environment-session") return;
    const engine = yield* OrchestrationEngine.OrchestrationEngineService;
    const createdAt = yield* nowIso;
    yield* engine.dispatch({
      type: "thread.activity.append",
      commandId: yield* newCommandId("log"),
      threadId: invocation.threadId,
      activity: {
        id: yield* newId(EventId.make),
        tone: options.tone ?? "info",
        kind,
        summary: threadsWorkLogSummary(kind, payload),
        payload,
        turnId: null,
        createdAt,
      },
      createdAt,
    });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("threads work log append failed", { kind, cause }),
    ),
  );

const projectList = Effect.fn("ThreadsToolkit.project_list")(function* (
  _input: Record<string, never>,
): Effect.fn.Return<ThreadsProjectListResult, ThreadsToolError, Deps> {
  yield* requireCapability("project_list");
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const shell = yield* snapshots
    .getShellSnapshot()
    .pipe(Effect.mapError((cause) => toolError("project_list", null, cause.message)));
  return {
    projects: shell.projects.map((project) => ({
      projectId: project.id,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      defaultModelSelection: project.defaultModelSelection,
      updatedAt: project.updatedAt,
    })),
  };
});

/**
 * Normalize a caller-supplied workspace root exactly as the WebSocket layer
 * does before dispatch (`~` expansion, absolute resolution, existence and
 * directory checks, and the optional create), so a project made over MCP is
 * rooted the same way one made in the UI is.
 */
const normalizeWorkspaceRoot = (
  tool: ThreadsToolName,
  workspaceRoot: string,
  options: { readonly createIfMissing?: boolean } = {},
) =>
  Effect.gen(function* () {
    const paths = yield* WorkspacePaths.WorkspacePaths;
    return yield* paths
      .normalizeWorkspaceRoot(workspaceRoot, options)
      .pipe(Effect.mapError((cause) => toolError(tool, null, cause.message)));
  });

const readProject = (tool: ThreadsToolName, projectId: ProjectId) =>
  Effect.gen(function* () {
    const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
    const project = yield* snapshots
      .getProjectShellById(projectId)
      .pipe(Effect.mapError((cause) => toolError(tool, null, cause.message)));
    if (Option.isNone(project)) {
      return yield* toolError(tool, null, `project ${projectId} not found`);
    }
    return project.value;
  });

const projectCreate = Effect.fn("ThreadsToolkit.project_create")(function* (
  input: ThreadsCreateProjectInput,
): Effect.fn.Return<ThreadsCreateProjectResult, ThreadsToolError, Deps> {
  yield* requireCapability("project_create");
  const workspaceRoot = yield* normalizeWorkspaceRoot("project_create", input.workspaceRoot, {
    createIfMissing: input.createWorkspaceRootIfMissing === true,
  });
  const projectId = yield* newId(ProjectId.make);
  const { sequence } = yield* dispatch("project_create", null, {
    type: "project.create",
    commandId: yield* newCommandId("create-project"),
    projectId,
    title: input.title,
    workspaceRoot,
    createWorkspaceRootIfMissing: input.createWorkspaceRootIfMissing === true,
    defaultModelSelection: input.defaultModelSelection ?? null,
    createdAt: yield* nowIso,
  });
  return { projectId, title: input.title, workspaceRoot, sequence };
});

const projectUpdate = Effect.fn("ThreadsToolkit.project_update")(function* (
  input: ThreadsUpdateProjectInput,
): Effect.fn.Return<ThreadsProjectMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("project_update");
  const { projectId } = input;
  if (
    input.title === undefined &&
    input.workspaceRoot === undefined &&
    input.defaultModelSelection === undefined &&
    input.defaultThreadEnvMode === undefined &&
    input.faviconPath === undefined &&
    input.scripts === undefined
  ) {
    return yield* toolError(
      "project_update",
      null,
      `pass at least one of title, workspaceRoot, defaultModelSelection, defaultThreadEnvMode, faviconPath, scripts (project ${projectId})`,
    );
  }
  yield* readProject("project_update", projectId);
  const workspaceRoot =
    input.workspaceRoot === undefined
      ? undefined
      : yield* normalizeWorkspaceRoot("project_update", input.workspaceRoot);
  const { sequence } = yield* dispatch("project_update", null, {
    type: "project.meta.update",
    commandId: yield* newCommandId("update-project"),
    projectId,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
    ...(input.defaultModelSelection === undefined
      ? {}
      : { defaultModelSelection: input.defaultModelSelection }),
    ...(input.defaultThreadEnvMode === undefined
      ? {}
      : { defaultThreadEnvMode: input.defaultThreadEnvMode }),
    ...(input.faviconPath === undefined ? {} : { faviconPath: input.faviconPath }),
    ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
  });
  return { projectId, sequence };
});

const projectDelete = Effect.fn("ThreadsToolkit.project_delete")(function* (
  input: ThreadsDeleteProjectInput,
): Effect.fn.Return<ThreadsProjectMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("project_delete");
  yield* requireConfirmed("project_delete", null, input.confirm);
  yield* readProject("project_delete", input.projectId);
  const { sequence } = yield* dispatch("project_delete", null, {
    type: "project.delete",
    commandId: yield* newCommandId("delete-project"),
    projectId: input.projectId,
    ...(input.force === undefined ? {} : { force: input.force }),
  });
  return { projectId: input.projectId, sequence };
});

const threadList = Effect.fn("ThreadsToolkit.thread_list")(function* (
  input: ThreadsThreadListInput,
): Effect.fn.Return<ThreadsThreadListResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_list");
  // Capture the read boundary before loading the snapshots. A caller can pass
  // this back as `updatedAfter` without missing updates that happen during the
  // snapshot read.
  const serverTime = yield* nowIso;
  const updatedAfterMs =
    input.updatedAfter === undefined ? undefined : Date.parse(input.updatedAfter);
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const states = new Set<ThreadsThreadState>(input.state ?? ACTIVE_THREAD_STATES);
  // Archived shells live in their own snapshot so the UI never bootstraps
  // them; only read it when the caller asked for archived threads.
  const wantsActive = ACTIVE_THREAD_STATES.some((state) => states.has(state));
  const active = wantsActive
    ? yield* snapshots
        .getShellSnapshot()
        .pipe(Effect.mapError((cause) => toolError("thread_list", null, cause.message)))
    : null;
  const archived = states.has("archived")
    ? yield* snapshots
        .getArchivedShellSnapshot()
        .pipe(Effect.mapError((cause) => toolError("thread_list", null, cause.message)))
    : null;
  const matched = [...(active?.threads ?? []), ...(archived?.threads ?? [])]
    .filter((shell) => input.projectId === undefined || shell.projectId === input.projectId)
    .map(threadsThreadSummary)
    .filter((summary) => states.has(summary.state))
    .filter((summary) => input.includeSettled !== false || !summary.settled)
    .filter(
      (summary) =>
        updatedAfterMs === undefined ||
        [
          summary.updatedAt,
          summary.latestTurn?.requestedAt,
          summary.latestTurn?.completedAt ?? undefined,
        ].some((timestamp) => timestamp !== undefined && Date.parse(timestamp) > updatedAfterMs),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const limit = input.limit ?? DEFAULT_LIST_LIMIT;
  return {
    threads: matched.slice(0, limit),
    total: matched.length,
    hasMore: matched.length > limit,
    updatedAfter: input.updatedAfter ?? null,
    serverTime,
  };
});

const threadTranscript = Effect.fn("ThreadsToolkit.thread_transcript")(function* (
  input: ThreadsTranscriptInput,
): Effect.fn.Return<ThreadsTranscriptResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_transcript");
  const shell = yield* readShell("thread_transcript", input.threadId);
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const window: OrchestrationThreadDetailWindow = {
    turnLimit: input.turnLimit ?? DEFAULT_TRANSCRIPT_TURNS,
    ...(input.beforeCursor === undefined ? {} : { beforeCursor: input.beforeCursor }),
  };
  const snapshot = yield* snapshots
    .getThreadDetailSnapshot(input.threadId, window)
    .pipe(
      Effect.mapError((cause) => toolError("thread_transcript", input.threadId, cause.message)),
    );
  if (Option.isNone(snapshot)) {
    return yield* toolError("thread_transcript", input.threadId, "thread not found or archived");
  }
  const maxChars = input.maxChars ?? DEFAULT_MAX_CHARS;
  return {
    threadId: shell.id,
    title: shell.title,
    state: threadsThreadState(shell),
    messages: snapshot.value.thread.messages.map((message) => {
      const bounded = truncateText(message.text, maxChars);
      return {
        messageId: message.id,
        role: message.role,
        text: bounded.text,
        truncated: bounded.truncated,
        turnId: message.turnId,
        streaming: message.streaming,
        originThreadId: message.origin?.threadId ?? null,
        createdAt: message.createdAt,
      };
    }),
    page: {
      beforeCursor: snapshot.value.page?.beforeCursor ?? null,
      hasMore: snapshot.value.page?.hasMore ?? false,
    },
  };
});

const SUMMARY_ACTIVITY_KINDS: ReadonlyArray<string> = [
  WORKSPACE_STATE_ACTIVITY_KIND,
  "task.completed",
  ...Object.values(EXOWATT_THREADS_ACTIVITY_KINDS),
];

const summarizeThread = (
  threadId: ThreadId,
  limit: number,
  maxChars: number,
): Effect.Effect<ThreadsSummariesResult, ThreadsToolError, Deps> =>
  Effect.gen(function* () {
    const shell = yield* readShell("thread_summaries", threadId);
    const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
    const detail = yield* snapshots
      .getThreadDetailById(threadId, { activityKinds: SUMMARY_ACTIVITY_KINDS })
      .pipe(Effect.mapError((cause) => toolError("thread_summaries", threadId, cause.message)));
    if (Option.isNone(detail)) {
      return yield* toolError("thread_summaries", threadId, "thread not found or archived");
    }
    const latestTurn = shell.latestTurn;
    // The turn's final assistant message when the turn has settled; while it is
    // still streaming, the latest assistant message of that turn.
    const messages = detail.value.messages;
    const latestAssistant =
      latestTurn === null
        ? undefined
        : (messages.find((message) => message.id === latestTurn.assistantMessageId) ??
          messages.findLast(
            (message) => message.role === "assistant" && message.turnId === latestTurn.turnId,
          ));
    const latestText =
      latestAssistant === undefined ? null : truncateText(latestAssistant.text, maxChars);
    const artifacts = groupThreadArtifacts(
      yield* snapshots
        .listThreadArtifacts(threadId)
        .pipe(Effect.mapError((cause) => toolError("thread_summaries", threadId, cause.message))),
    );
    return {
      threadId: shell.id,
      title: shell.title,
      state: threadsThreadState(shell),
      latestTurn,
      latestAssistantText: latestText?.text ?? null,
      latestAssistantTruncated: latestText?.truncated ?? false,
      latestWorkspaceState: threadsLatestWorkspaceState(
        detail.value.activities,
        shell.latestTurn?.turnId ?? null,
      ),
      taskCompletions: threadsTaskCompletions(detail.value.activities, { limit, maxChars }),
      workLog: threadsWorkLog(detail.value.activities, limit),
      artifactCounts: {
        outputs: artifacts.outputs.length,
        sources: artifacts.sources.length,
      },
    };
  });

const threadArtifacts = Effect.fn("ThreadsToolkit.thread_artifacts")(function* (
  input: ThreadsArtifactsInput,
): Effect.fn.Return<ThreadsArtifactsResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_artifacts");
  const shell = yield* readShell("thread_artifacts", input.threadId);
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const rows = yield* snapshots
    .listThreadArtifacts(shell.id)
    .pipe(Effect.mapError((cause) => toolError("thread_artifacts", shell.id, cause.message)));
  const { outputs, sources } = groupThreadArtifacts(rows);
  const keep = (artifact: { readonly pinned: boolean }) =>
    input.pinnedOnly !== true || artifact.pinned;
  return {
    threadId: shell.id,
    outputs: outputs.filter(keep),
    sources: sources.filter(keep),
    counts: { outputs: outputs.length, sources: sources.length },
  };
});

const threadSummaries = Effect.fn("ThreadsToolkit.thread_summaries")(function* (
  input: ThreadsSummariesInput,
): Effect.fn.Return<ThreadsSummariesToolResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_summaries");
  const limit = input.limit ?? DEFAULT_SUMMARY_LIMIT;
  const maxChars = input.maxChars ?? DEFAULT_MAX_CHARS;
  if (input.threadIds !== undefined) {
    // Read-only batches are atomic from the caller's perspective: the first
    // missing or archived thread fails the whole response rather than returning
    // a partial summaries array.
    const summaries = [];
    for (const threadId of input.threadIds) {
      summaries.push(yield* summarizeThread(threadId, limit, maxChars));
    }
    return { summaries };
  }
  if (input.threadId === undefined) {
    return yield* toolError("thread_summaries", null, "pass exactly one threadId or threadIds");
  }
  return yield* summarizeThread(input.threadId, limit, maxChars);
});

const threadStatus = Effect.fn("ThreadsToolkit.thread_status")(function* (
  input: ThreadsThreadTargetInput,
): Effect.fn.Return<ThreadsThreadStatus, ThreadsToolError, Deps> {
  yield* requireCapability("thread_status");
  return yield* readStatus("thread_status", input.threadId);
});

const threadDetail = Effect.fn("ThreadsToolkit.thread_detail")(function* (
  input: ThreadsThreadTargetInput,
): Effect.fn.Return<ThreadsThreadDetail, ThreadsToolError, Deps> {
  yield* requireCapability("thread_detail");
  const shell = yield* readShell("thread_detail", input.threadId);
  return threadsThreadDetail(shell, yield* readPendingRequests("thread_detail", shell));
});

const threadSearch = Effect.fn("ThreadsToolkit.thread_search")(function* (
  input: ThreadsSearchInput,
): Effect.fn.Return<ThreadsSearchResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_search");
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  // The projection bounds the scan and the response itself; pass the caller's
  // limit through rather than re-deriving one.
  return yield* snapshots
    .searchThreads({
      query: input.query,
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    })
    .pipe(Effect.mapError((cause) => toolError("thread_search", null, cause.message)));
});

/** The checkpoint range one `thread_diff` call resolves to. */
export interface ThreadsDiffRange {
  readonly fromTurnCount: number;
  readonly toTurnCount: number;
  readonly full: boolean;
}

/**
 * Resolve the three accepted input forms onto one range, or say why the input
 * is ambiguous. Pure, so the rules are tested without a checkpoint store.
 */
export function threadsDiffRange(
  input: ThreadsDiffInput,
): ThreadsDiffRange | { readonly error: string } {
  if (input.full === true) {
    if (input.fromTurnCount !== undefined) {
      return {
        error:
          "full: true always starts at the thread's first turn; drop fromTurnCount or drop full",
      };
    }
    const toTurnCount = input.toTurnCount ?? input.turnCount;
    if (toTurnCount === undefined) {
      return { error: "pass toTurnCount (or turnCount) alongside full: true" };
    }
    return { fromTurnCount: 0, toTurnCount, full: true };
  }
  if (input.turnCount !== undefined) {
    if (input.fromTurnCount !== undefined || input.toTurnCount !== undefined) {
      return {
        error:
          "pass either turnCount (one turn) or fromTurnCount + toTurnCount (a range), not both",
      };
    }
    return { fromTurnCount: input.turnCount - 1, toTurnCount: input.turnCount, full: false };
  }
  if (input.fromTurnCount === undefined || input.toTurnCount === undefined) {
    return {
      error:
        "pass turnCount for one turn, fromTurnCount + toTurnCount for a range, or full: true with toTurnCount",
    };
  }
  if (input.fromTurnCount > input.toTurnCount) {
    return { error: "fromTurnCount must be less than or equal to toTurnCount" };
  }
  return { fromTurnCount: input.fromTurnCount, toTurnCount: input.toTurnCount, full: false };
}

const threadDiff = Effect.fn("ThreadsToolkit.thread_diff")(function* (
  input: ThreadsDiffInput,
): Effect.fn.Return<ThreadsDiffResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_diff");
  const range = threadsDiffRange(input);
  if ("error" in range) {
    return yield* toolError("thread_diff", input.threadId, range.error);
  }
  const diffs = yield* CheckpointDiffQuery.CheckpointDiffQuery;
  const whitespace =
    input.ignoreWhitespace === undefined ? {} : { ignoreWhitespace: input.ignoreWhitespace };
  const result = yield* (
    range.full
      ? diffs.getFullThreadDiff({
          threadId: input.threadId,
          toTurnCount: range.toTurnCount,
          ...whitespace,
        })
      : diffs.getTurnDiff({
          threadId: input.threadId,
          fromTurnCount: range.fromTurnCount,
          toTurnCount: range.toTurnCount,
          ...whitespace,
        })
  ).pipe(Effect.mapError((cause) => toolError("thread_diff", input.threadId, cause.message)));
  // A patch is the one read here that can be arbitrarily large, so it is
  // bounded like the transcript is: cut it and say so rather than blowing up
  // the caller's context.
  const bounded = truncateText(result.diff, input.maxChars ?? DEFAULT_DIFF_MAX_CHARS);
  return {
    threadId: input.threadId,
    fromTurnCount: result.fromTurnCount,
    toTurnCount: result.toTurnCount,
    full: range.full,
    diff: bounded.text,
    truncated: bounded.truncated,
  };
});

const threadForward = Effect.fn("ThreadsToolkit.thread_forward")(function* (
  input: ThreadsForwardInput,
): Effect.fn.Return<ThreadsForwardResult, ThreadsToolError, Deps> {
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
    ...callerOrigin(invocation),
    createdAt: yield* nowIso,
  });
  yield* logWork("command-center.forwarded", {
    targetThreadId: input.threadId,
    targetTitle: target.title,
    messageId,
  });
  return { threadId: input.threadId, messageId, sequence };
});

const threadCreate = Effect.fn("ThreadsToolkit.thread_create")(function* (
  input: ThreadsCreateThreadInput,
): Effect.fn.Return<ThreadsCreateThreadResult, ThreadsToolError, Deps> {
  const invocation = yield* requireCapability("thread_create");
  // A coordinating thread inherits its own project, model fallback and runtime mode;
  // a caller with no thread has to name the project and gets the defaults.
  const caller =
    invocation.principal !== "environment-session"
      ? yield* readShell("thread_create", invocation.threadId)
      : null;
  const projectId = input.projectId ?? caller?.projectId;
  if (projectId === undefined) {
    return yield* toolError(
      "thread_create",
      null,
      "projectId is required when not called from a thread (see project_list)",
    );
  }
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const project = yield* snapshots
    .getProjectShellById(projectId)
    .pipe(Effect.mapError((cause) => toolError("thread_create", null, cause.message)));
  if (Option.isNone(project)) {
    return yield* toolError("thread_create", null, `project ${projectId} not found`);
  }
  // An explicit modelSelection wins; otherwise new worker threads get the
  // project's default, not the caller's own, so the new worker can use its
  // intended model and thinking level.
  const modelSelection =
    input.modelSelection ?? project.value.defaultModelSelection ?? caller?.modelSelection;
  if (modelSelection === undefined || modelSelection === null) {
    return yield* toolError(
      "thread_create",
      null,
      `project ${projectId} has no default model; pass modelSelection or set a default in the project settings`,
    );
  }
  const runtimeMode = input.runtimeMode ?? caller?.runtimeMode ?? DEFAULT_RUNTIME_MODE;
  const interactionMode = input.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE;
  const threadId = yield* newId(ThreadId.make);
  const messageId = yield* newId(MessageId.make);
  const title = input.title ?? deriveThreadTitle(input.text);
  const createdAt = yield* nowIso;
  // Shared with the feads "Open as P3 thread" action; the originating thread
  // is stamped so the UI can attribute the thread and its first turn.
  const { sequence } = yield* startThreadWithMessage({
    threadId,
    projectId,
    title,
    modelSelection,
    runtimeMode,
    interactionMode,
    branch: input.branch ?? null,
    worktreePath: input.worktreePath ?? null,
    messageId,
    text: input.text,
    ...callerOrigin(invocation),
    createdAt,
    commandSource: "command-center",
  }).pipe(Effect.mapError((cause) => toolError("thread_create", threadId, cause.message)));
  yield* logWork("command-center.dispatched", { targetThreadId: threadId, targetTitle: title });
  return { threadId, title, messageId, sequence };
});

const threadUpdate = Effect.fn("ThreadsToolkit.thread_update")(function* (
  input: ThreadsUpdateInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_update");
  const { threadId } = input;
  // Everything `thread.meta.update` carries in one command.
  const wantsMeta =
    input.title !== undefined ||
    input.regenerateTitle !== undefined ||
    input.modelSelection !== undefined ||
    input.icon !== undefined ||
    input.branch !== undefined ||
    input.worktreePath !== undefined;
  if (
    !wantsMeta &&
    input.runtimeMode === undefined &&
    input.interactionMode === undefined &&
    input.settled === undefined &&
    input.archived === undefined &&
    input.pinned === undefined &&
    input.snoozedUntil === undefined
  ) {
    return yield* toolError(
      "thread_update",
      threadId,
      "pass at least one of title, regenerateTitle, modelSelection, icon, branch, worktreePath, runtimeMode, interactionMode, settled, archived, pinned, snoozedUntil",
    );
  }
  // The command schema forbids the pair, and a direct engine dispatch skips
  // that decode, so the refusal has to live here.
  if (input.title !== undefined && input.regenerateTitle === true) {
    return yield* toolError(
      "thread_update",
      threadId,
      "pass either title or regenerateTitle, not both",
    );
  }
  // Each field is its own orchestration command; the engine enforces the
  // lifecycle rules (e.g. only an archived thread can be unarchived), so a
  // bad combination fails on the command that breaks it. Reported sequence
  // is the last event produced.
  let sequence = 0;
  if (wantsMeta) {
    ({ sequence } = yield* dispatch("thread_update", threadId, {
      type: "thread.meta.update",
      commandId: yield* newCommandId("update-meta"),
      threadId,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.regenerateTitle === undefined ? {} : { regenerateTitle: input.regenerateTitle }),
      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      ...(input.icon === undefined ? {} : { icon: input.icon }),
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      ...(input.worktreePath === undefined ? {} : { worktreePath: input.worktreePath }),
    }));
  }
  if (input.interactionMode !== undefined) {
    ({ sequence } = yield* dispatch("thread_update", threadId, {
      type: "thread.interaction-mode.set",
      commandId: yield* newCommandId("update-interaction-mode"),
      threadId,
      interactionMode: input.interactionMode,
      createdAt: yield* nowIso,
    }));
  }
  if (input.runtimeMode !== undefined) {
    ({ sequence } = yield* dispatch("thread_update", threadId, {
      type: "thread.runtime-mode.set",
      commandId: yield* newCommandId("update-runtime-mode"),
      threadId,
      runtimeMode: input.runtimeMode,
      createdAt: yield* nowIso,
    }));
  }
  if (input.settled !== undefined) {
    ({ sequence } = yield* dispatch(
      "thread_update",
      threadId,
      input.settled
        ? { type: "thread.settle", commandId: yield* newCommandId("settle"), threadId }
        : {
            type: "thread.unsettle",
            commandId: yield* newCommandId("unsettle"),
            threadId,
            reason: "user",
          },
    ));
  }
  if (input.archived !== undefined) {
    ({ sequence } = yield* dispatch("thread_update", threadId, {
      type: input.archived ? "thread.archive" : "thread.unarchive",
      commandId: yield* newCommandId(input.archived ? "archive" : "unarchive"),
      threadId,
    }));
  }
  if (input.pinned !== undefined) {
    ({ sequence } = yield* dispatch(
      "thread_update",
      threadId,
      input.pinned
        ? { type: "thread.pin", commandId: yield* newCommandId("pin"), threadId }
        : { type: "thread.unpin", commandId: yield* newCommandId("unpin"), threadId },
    ));
  }
  if (input.snoozedUntil !== undefined) {
    ({ sequence } = yield* dispatch(
      "thread_update",
      threadId,
      input.snoozedUntil === null
        ? {
            type: "thread.unsnooze",
            commandId: yield* newCommandId("unsnooze"),
            threadId,
            reason: "user",
          }
        : {
            type: "thread.snooze",
            commandId: yield* newCommandId("snooze"),
            threadId,
            snoozedUntil: input.snoozedUntil,
          },
    ));
  }
  return { threadId, sequence };
});

const threadInterrupt = Effect.fn("ThreadsToolkit.thread_interrupt")(function* (
  input: ThreadsInterruptInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_interrupt");
  const { sequence } = yield* dispatch("thread_interrupt", input.threadId, {
    type: "thread.turn.interrupt",
    commandId: yield* newCommandId("interrupt"),
    threadId: input.threadId,
    ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
    createdAt: yield* nowIso,
  });
  return { threadId: input.threadId, sequence };
});

const threadStop = Effect.fn("ThreadsToolkit.thread_stop")(function* (
  input: ThreadsThreadTargetInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_stop");
  const { sequence } = yield* dispatch("thread_stop", input.threadId, {
    type: "thread.session.stop",
    commandId: yield* newCommandId("session-stop"),
    threadId: input.threadId,
    createdAt: yield* nowIso,
  });
  return { threadId: input.threadId, sequence };
});

const threadDelete = Effect.fn("ThreadsToolkit.thread_delete")(function* (
  input: ThreadsDeleteThreadInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_delete");
  yield* requireConfirmed("thread_delete", input.threadId, input.confirm);
  // No shell read first: an archived thread is deletable too, and the decider
  // is the authority on whether the id exists.
  const { sequence } = yield* dispatch("thread_delete", input.threadId, {
    type: "thread.delete",
    commandId: yield* newCommandId("delete-thread"),
    threadId: input.threadId,
  });
  return { threadId: input.threadId, sequence };
});

const threadPin = Effect.fn("ThreadsToolkit.thread_pin")(function* (
  input: ThreadsPinInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_pin");
  const { sequence } = yield* dispatch("thread_pin", input.threadId, {
    type: "thread.pin",
    commandId: yield* newCommandId("pin"),
    threadId: input.threadId,
    ...(input.orderKey === undefined ? {} : { orderKey: input.orderKey }),
  });
  return { threadId: input.threadId, sequence };
});

const threadUnpin = Effect.fn("ThreadsToolkit.thread_unpin")(function* (
  input: ThreadsThreadTargetInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_unpin");
  const { sequence } = yield* dispatch("thread_unpin", input.threadId, {
    type: "thread.unpin",
    commandId: yield* newCommandId("unpin"),
    threadId: input.threadId,
  });
  return { threadId: input.threadId, sequence };
});

const threadPinReorder = Effect.fn("ThreadsToolkit.thread_pin_reorder")(function* (
  input: ThreadsPinReorderInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_pin_reorder");
  const { sequence } = yield* dispatch("thread_pin_reorder", input.threadId, {
    type: "thread.pin.reorder",
    commandId: yield* newCommandId("pin-reorder"),
    threadId: input.threadId,
    orderKey: input.orderKey,
  });
  return { threadId: input.threadId, sequence };
});

const threadSnooze = Effect.fn("ThreadsToolkit.thread_snooze")(function* (
  input: ThreadsSnoozeInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_snooze");
  const { sequence } = yield* dispatch("thread_snooze", input.threadId, {
    type: "thread.snooze",
    commandId: yield* newCommandId("snooze"),
    threadId: input.threadId,
    snoozedUntil: input.snoozedUntil,
  });
  return { threadId: input.threadId, sequence };
});

const threadUnsnooze = Effect.fn("ThreadsToolkit.thread_unsnooze")(function* (
  input: ThreadsThreadTargetInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_unsnooze");
  // Commands only ever carry "user": timer and activity wakes are decided
  // server-side (see ThreadUnsnoozeCommand).
  const { sequence } = yield* dispatch("thread_unsnooze", input.threadId, {
    type: "thread.unsnooze",
    commandId: yield* newCommandId("unsnooze"),
    threadId: input.threadId,
    reason: "user",
  });
  return { threadId: input.threadId, sequence };
});

const threadRevert = Effect.fn("ThreadsToolkit.thread_revert")(function* (
  input: ThreadsRevertInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_revert");
  yield* requireConfirmed("thread_revert", input.threadId, input.confirm);
  const { sequence } = yield* dispatch("thread_revert", input.threadId, {
    type: "thread.checkpoint.revert",
    commandId: yield* newCommandId("revert"),
    threadId: input.threadId,
    turnCount: input.turnCount,
    createdAt: yield* nowIso,
  });
  return { threadId: input.threadId, sequence };
});

const threadRespond = Effect.fn("ThreadsToolkit.thread_respond")(function* (
  input: ThreadsRespondInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_respond");
  const status = yield* readStatus("thread_respond", input.threadId);
  if (input.decision !== undefined && input.answers !== undefined) {
    return yield* toolError(
      "thread_respond",
      input.threadId,
      "pass either decision (approval) or answers (question), not both",
    );
  }
  // When the thread has exactly one open request, callers should not have to
  // carry its id around: that is the one being answered.
  const wanted = input.decision !== undefined ? "approval" : "question";
  const candidates = status.pendingRequests.filter((request) => request.kind === wanted);
  const request =
    input.requestId !== undefined
      ? candidates.find((candidate) => candidate.requestId === input.requestId)
      : candidates.length === 1
        ? candidates[0]
        : undefined;
  const requestId =
    input.requestId ??
    (request !== undefined
      ? request.requestId
      : yield* toolError(
          "thread_respond",
          input.threadId,
          candidates.length === 0
            ? `the thread has no pending ${wanted}`
            : `the thread has ${candidates.length} pending ${wanted}s; pass requestId (${candidates.map((request) => request.requestId).join(", ")})`,
        ));
  const command: OrchestrationCommand | null =
    input.decision !== undefined
      ? {
          type: "thread.approval.respond",
          commandId: yield* newCommandId("approval"),
          threadId: input.threadId,
          requestId,
          decision: input.decision,
          createdAt: yield* nowIso,
        }
      : input.answers !== undefined
        ? {
            type: "thread.user-input.respond",
            commandId: yield* newCommandId("user-input"),
            threadId: input.threadId,
            requestId,
            answers:
              request !== undefined
                ? threadsNormalizeAnswers(input.answers, request)
                : input.answers,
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
  yield* logWork("command-center.responded", {
    targetThreadId: input.threadId,
    targetTitle: status.title,
    requestKind: wanted,
  });
  return { threadId: input.threadId, sequence };
});

const threadSupervise = Effect.fn("ThreadsToolkit.thread_supervise")(function* (
  input: ThreadsSuperviseInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  const invocation = yield* requireCapability("thread_supervise");
  if (input.threadId === invocation.threadId) {
    return yield* toolError("thread_supervise", input.threadId, "a thread cannot supervise itself");
  }
  const target = yield* readShell("thread_supervise", input.threadId);
  const { sequence } = yield* dispatch("thread_supervise", input.threadId, {
    type: "thread.supervision.set",
    commandId: yield* newCommandId("supervise"),
    threadId: input.threadId,
    supervisorThreadId: invocation.threadId,
    ...(input.policy === undefined ? {} : { policy: input.policy }),
  });
  yield* logWork("command-center.supervising", {
    targetThreadId: input.threadId,
    targetTitle: target.title,
  });
  return { threadId: input.threadId, sequence };
});

const threadRelease = Effect.fn("ThreadsToolkit.thread_release")(function* (
  input: ThreadsThreadTargetInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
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
  yield* logWork("command-center.released", {
    targetThreadId: input.threadId,
    targetTitle: shell.title,
  });
  return { threadId: input.threadId, sequence };
});

const threadUnsupervise = Effect.fn("ThreadsToolkit.thread_unsupervise")(function* (
  input: ThreadsThreadTargetInput,
): Effect.fn.Return<ThreadsMutationResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_unsupervise");
  const target = yield* readShell("thread_unsupervise", input.threadId);
  const { sequence } = yield* dispatch("thread_unsupervise", input.threadId, {
    type: "thread.supervision.clear",
    commandId: yield* newCommandId("unsupervise"),
    threadId: input.threadId,
  });
  yield* logWork("command-center.unsupervised", {
    targetThreadId: input.threadId,
    targetTitle: target.title,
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

const threadListen = Effect.fn("ThreadsToolkit.thread_listen")(function* (
  input: ThreadsListenInput,
): Effect.fn.Return<ThreadsListenResult, ThreadsToolError, Deps> {
  yield* requireCapability("thread_listen");
  const engine = yield* OrchestrationEngine.OrchestrationEngineService;
  const timeoutMs = Math.min(input.timeoutMs ?? THREADS_LISTEN_MAX_MS, THREADS_LISTEN_MAX_MS);
  const startedAt = yield* Clock.currentTimeMillis;
  const deadline = startedAt + timeoutMs;

  // Work log: "listening" when the listener attaches, and how it let go when
  // it returns — including being cut off, so the UI never shows a stale
  // "watched by" for a listener that is gone.
  const target = yield* readShell("thread_listen", input.threadId);
  const listenId = NodeCrypto.randomUUID();
  const logPayload: ThreadsWorkLogPayload = {
    targetThreadId: input.threadId,
    targetTitle: target.title,
    listenId,
  };
  yield* logWork("command-center.listen.started", logPayload);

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
        const status = yield* readStatus("thread_listen", input.threadId);
        const milestone = threadsMilestone(status.state);
        const now = yield* Clock.currentTimeMillis;
        if (milestone !== null) {
          return {
            threadId: input.threadId,
            milestone,
            summary: threadsListenSummary(milestone, status),
            status,
            waitedMs: now - startedAt,
          };
        }
        const remaining = deadline - now;
        if (remaining <= 0) {
          return {
            threadId: input.threadId,
            milestone: "timeout" as const,
            summary: threadsListenSummary("timeout", status),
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
  ).pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit)
        ? logWork(
            "command-center.listen.ended",
            { ...logPayload, outcome: exit.value.milestone },
            { tone: exit.value.milestone === "failed" ? "error" : "info" },
          )
        : Exit.hasInterrupts(exit)
          ? logWork("command-center.listen.ended", { ...logPayload, outcome: "interrupted" })
          : Effect.void,
    ),
  );
});

export const threadsHandlers = {
  project_list: projectList,
  project_create: projectCreate,
  project_update: projectUpdate,
  project_delete: projectDelete,
  thread_list: threadList,
  thread_search: threadSearch,
  thread_status: threadStatus,
  thread_detail: threadDetail,
  thread_transcript: threadTranscript,
  thread_summaries: threadSummaries,
  thread_artifacts: threadArtifacts,
  thread_diff: threadDiff,
  thread_forward: threadForward,
  thread_create: threadCreate,
  thread_update: threadUpdate,
  thread_respond: threadRespond,
  thread_interrupt: threadInterrupt,
  thread_stop: threadStop,
  thread_delete: threadDelete,
  thread_pin: threadPin,
  thread_unpin: threadUnpin,
  thread_pin_reorder: threadPinReorder,
  thread_snooze: threadSnooze,
  thread_unsnooze: threadUnsnooze,
  thread_revert: threadRevert,
  thread_supervise: threadSupervise,
  thread_release: threadRelease,
  thread_unsupervise: threadUnsupervise,
  thread_listen: threadListen,
} satisfies Parameters<typeof ThreadsToolkit.toLayer>[0];

export const ThreadsToolkitHandlersLive = ThreadsToolkit.toLayer(threadsHandlers);

/** @deprecated Use ThreadsToolkitHandlersLive. */
export const CommandCenterToolkitHandlersLive = ThreadsToolkitHandlersLive;
