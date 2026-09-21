// Exowatt distro: MCP tool contracts for Threads coordination.
//
// These schemas describe the `thread_*` and `project_*` tools that in-app and
// outside coding agents use to coordinate through P3. They are deliberately
// thin: every mutation maps onto one existing orchestration command, and every
// read is a projection of the thread shell the UI already renders.
import * as Schema from "effect/Schema";

import {
  ApprovalRequestId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
  TurnId,
} from "./baseSchemas.ts";
import { ThreadEnvMode } from "./environment.ts";
import {
  ModelSelection,
  OrchestrationLatestTurn,
  OrchestrationMessageRole,
  OrchestrationThreadSearchMatch,
  ProjectFaviconPath,
  ProjectScript,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  RuntimeMode,
  ThreadLinkedPullRequest,
  ThreadOrigin,
  ThreadSupervision,
} from "./orchestration.ts";
import { SubagentIconName } from "./subagentIcons.ts";
import { ThreadArtifact } from "./threadArtifacts.ts";

/** MCP capability a credential must carry to call the Threads tools. */
export const EXOWATT_THREADS_MCP_CAPABILITY = "command-center";

/**
 * Where a thread stands from an agent's point of view.
 *
 * - `running`: a turn is in flight (or the session is starting).
 * - `needs-you`: waiting on a human — an approval, a question, or a plan to
 *   accept. The agent surfaces it; it never answers on its own.
 * - `failed`: the latest turn or session errored, or the supervisor gave up
 *   and put the thread on hold.
 * - `finished`: the latest turn completed and nothing is pending.
 * - `idle`: no turn has run yet, or the last one was interrupted.
 * - `archived`: the thread is archived; nothing more will happen.
 */
export const ThreadsThreadState = Schema.Literals([
  "running",
  "needs-you",
  "failed",
  "finished",
  "idle",
  "archived",
]);
export type ThreadsThreadState = typeof ThreadsThreadState.Type;

/** The three states a listener returns on; `timeout` means "still going". */
export const ThreadsMilestone = Schema.Literals(["finished", "needs-you", "failed", "timeout"]);
export type ThreadsMilestone = typeof ThreadsMilestone.Type;

/**
 * One thing a thread is waiting on the user for, in the words the thread
 * used. The agent shows it verbatim and passes the user's answer back with
 * `thread_respond`.
 */
export const ThreadsPendingRequest = Schema.Struct({
  requestId: ApprovalRequestId,
  kind: Schema.Literals(["approval", "question"]),
  /** What the thread asked: the approval detail or the question text(s). */
  prompt: TrimmedNonEmptyString,
  /** Choices offered, when any; approvals accept `decision`, questions `answers`. */
  options: Schema.Array(TrimmedNonEmptyString),
  /** Question ids to key `answers` by; empty for approvals. */
  questionIds: Schema.Array(TrimmedNonEmptyString),
});
export type ThreadsPendingRequest = typeof ThreadsPendingRequest.Type;

/** Latest durable Phi workspace-state recorded for a thread, if Phi supplied one. */
export const ThreadsWorkspaceState = Schema.Struct({
  endState: Schema.Literals(["complete", "awaiting-human", "mid-work", "blocked-approval"]),
  question: Schema.NullOr(TrimmedNonEmptyString),
  openItems: Schema.Array(TrimmedNonEmptyString),
  feadsEpic: Schema.NullOr(TrimmedNonEmptyString),
  recordedAt: IsoDateTime,
});
export type ThreadsWorkspaceState = typeof ThreadsWorkspaceState.Type;

const threadsThreadSummaryFields = {
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  state: ThreadsThreadState,
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  sessionStatus: Schema.NullOr(TrimmedNonEmptyString),
  sessionError: Schema.NullOr(TrimmedNonEmptyString),
  hasPendingApprovals: Schema.Boolean,
  hasPendingUserInput: Schema.Boolean,
  hasActionableProposedPlan: Schema.Boolean,
  supervision: Schema.NullOr(ThreadSupervision),
  /**
   * true when the thread sits on the sidebar's settled shelf — the user is
   * done with it for now. Derived from `settledOverride` / `settledAt` the
   * same way the sidebar derives it.
   */
  settled: Schema.Boolean,
  /** When the thread was put on the settled shelf; null when it is not. */
  settledAt: Schema.NullOr(IsoDateTime),
  /** The user's explicit settle/unsettle, when they made one; null otherwise. */
  settledOverride: Schema.NullOr(Schema.Literals(["settled", "active"])),
  updatedAt: IsoDateTime,
} as const;

/** One row of `thread_list`: the status without the (per-thread) pending requests. */
export const ThreadsThreadSummary = Schema.Struct(threadsThreadSummaryFields);
export type ThreadsThreadSummary = typeof ThreadsThreadSummary.Type;

export const ThreadsThreadStatus = Schema.Struct({
  ...threadsThreadSummaryFields,
  pendingRequests: Schema.Array(ThreadsPendingRequest),
  latestWorkspaceState: Schema.NullOr(ThreadsWorkspaceState),
}).annotate({
  description:
    "A compact view of one thread: where it stands and whether it is waiting on the user.",
});
export type ThreadsThreadStatus = typeof ThreadsThreadStatus.Type;

/**
 * Everything the thread header, sidebar row and composer show about one
 * thread, on top of `thread_status`: which model and modes it runs, where it
 * works (branch / worktree / linked PR), and the shelf flags the sidebar
 * sorts by. Read-only companion to `thread_update`.
 */
export const ThreadsThreadDetail = Schema.Struct({
  ...threadsThreadSummaryFields,
  pendingRequests: Schema.Array(ThreadsPendingRequest),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  /** Git branch the thread works on, when it was given one. */
  branch: Schema.NullOr(TrimmedNonEmptyString),
  /** Worktree the thread runs in; null means the project root. */
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  linkedPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
  /** true when the thread sits in the sidebar's pinned block. */
  pinned: Schema.Boolean,
  /** Fractional index the pinned block sorts by; null when never reordered. */
  pinOrderKey: Schema.NullOr(TrimmedNonEmptyString),
  /** Wake time while the thread is snoozed; null when it is not. */
  snoozedUntil: Schema.NullOr(IsoDateTime),
  archived: Schema.Boolean,
  icon: Schema.NullOr(SubagentIconName),
  /** The thread whose agent dispatched this one; null when created by hand. */
  origin: Schema.NullOr(ThreadOrigin),
  createdAt: IsoDateTime,
}).annotate({
  description: "Every field the P3 thread header and sidebar row render for one thread.",
});
export type ThreadsThreadDetail = typeof ThreadsThreadDetail.Type;

export const ThreadsProject = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  defaultModelSelection: Schema.NullOr(ModelSelection),
  updatedAt: IsoDateTime,
});
export type ThreadsProject = typeof ThreadsProject.Type;

export const ThreadsProjectListResult = Schema.Struct({
  projects: Schema.Array(ThreadsProject),
});
export type ThreadsProjectListResult = typeof ThreadsProjectListResult.Type;

const ThreadListTimestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/),
  Schema.makeFilter((value) => Number.isFinite(Date.parse(value))),
);

export const ThreadsThreadListInput = Schema.Struct({
  projectId: Schema.optional(
    ProjectId.annotate({ description: "Only threads in this project. Defaults to every project." }),
  ),
  state: Schema.optional(
    Schema.Array(ThreadsThreadState).annotate({
      description:
        'Only threads in these states, e.g. ["needs-you"]. Defaults to every active state; include `archived` to see archived threads.',
    }),
  ),
  limit: Schema.optional(
    PositiveInt.annotate({
      description: "Most recently updated threads to return. Defaults to 50.",
    }),
  ),
  updatedAfter: Schema.optional(
    ThreadListTimestamp.annotate({
      description:
        "Only return threads whose updatedAt, latest turn requestedAt, or latest turn completedAt is strictly after this ISO timestamp.",
    }),
  ),
  includeSettled: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Include threads the user put on the settled shelf (`settled: true`). Defaults to true. Pass false to drop them before `limit`; `total` and `hasMore` then count only the threads that were kept.",
    }),
  ),
});
export type ThreadsThreadListInput = typeof ThreadsThreadListInput.Type;

export const ThreadsThreadListResult = Schema.Struct({
  threads: Schema.Array(ThreadsThreadSummary),
  /** Threads that matched before `limit` was applied. */
  total: NonNegativeInt,
  /** True when `total` is larger than the returned page. */
  hasMore: Schema.Boolean,
  /** The timestamp supplied by the caller, or null when no filter was used. */
  updatedAfter: Schema.NullOr(IsoDateTime),
  /**
   * Read boundary. Use this as the next `updatedAfter` only when `hasMore` is
   * false; otherwise repeat the same `updatedAfter` with a larger `limit`.
   */
  serverTime: IsoDateTime,
});
export type ThreadsThreadListResult = typeof ThreadsThreadListResult.Type;

export const ThreadsTranscriptInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to read." }),
  turnLimit: Schema.optional(
    PositiveInt.annotate({
      description: "Turns per page, newest first. Defaults to 10.",
    }),
  ),
  beforeCursor: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Opaque `page.beforeCursor` from a previous page, to read older turns.",
    }),
  ),
  maxChars: Schema.optional(
    PositiveInt.annotate({
      description: "Truncate each message to this many characters. Defaults to 4000.",
    }),
  ),
});
export type ThreadsTranscriptInput = typeof ThreadsTranscriptInput.Type;

export const ThreadsTranscriptMessage = Schema.Struct({
  messageId: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  truncated: Schema.Boolean,
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  /** The thread that forwarded this message, when another agent did. */
  originThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
});
export type ThreadsTranscriptMessage = typeof ThreadsTranscriptMessage.Type;

export const ThreadsTranscriptResult = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
  state: ThreadsThreadState,
  /** Oldest first within the page. */
  messages: Schema.Array(ThreadsTranscriptMessage),
  page: Schema.Struct({
    /** Pass back as `beforeCursor` for the next older page; null when fully read. */
    beforeCursor: Schema.NullOr(TrimmedNonEmptyString),
    hasMore: Schema.Boolean,
  }),
});
export type ThreadsTranscriptResult = typeof ThreadsTranscriptResult.Type;

const threadsSummariesOptions = {
  limit: Schema.optional(
    PositiveInt.annotate({
      description: "Most recent entries to return per section. Defaults to 20.",
    }),
  ),
  maxChars: Schema.optional(
    PositiveInt.annotate({
      description:
        "Truncate each summary and the latest assistant message to this many characters. Defaults to 4000.",
    }),
  ),
} as const;

export const ThreadsSummariesInput = Schema.Struct({
  threadId: Schema.optional(ThreadId.annotate({ description: "The thread to summarize." })),
  threadIds: Schema.optional(
    Schema.Array(ThreadId).check(Schema.isMinLength(1), Schema.isMaxLength(20)).annotate({
      description:
        "Up to 20 threads to summarize in request order. If any thread is missing or archived, the entire batch fails and no summaries are returned.",
    }),
  ),
  ...threadsSummariesOptions,
})
  .check(
    Schema.makeFilter(
      (input) => (input.threadId === undefined) !== (input.threadIds === undefined),
    ),
  )
  .annotate({
    description:
      "Pass exactly one of threadId for the existing single-thread response or threadIds for a batch response. A batch is atomic: any missing or archived thread fails the whole request.",
  });
export type ThreadsSummariesInput = typeof ThreadsSummariesInput.Type;

/** A subagent / workflow task that finished, with the digest it reported. */
export const ThreadsTaskCompletion = Schema.Struct({
  taskId: TrimmedNonEmptyString,
  status: Schema.Literals(["completed", "failed", "stopped"]),
  title: Schema.NullOr(TrimmedNonEmptyString),
  summary: Schema.NullOr(Schema.String),
  /** `subagent-results` when the digest is the provider's own subagent result report. */
  resultOrigin: Schema.NullOr(Schema.Literal("subagent-results")),
  agentKind: Schema.NullOr(TrimmedNonEmptyString),
  turnId: Schema.NullOr(TurnId),
  createdAt: IsoDateTime,
});
export type ThreadsTaskCompletion = typeof ThreadsTaskCompletion.Type;

/** One work-log row: what this thread did to another thread. */
export const ThreadsWorkLogEntry = Schema.Struct({
  kind: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  targetThreadId: Schema.NullOr(ThreadId),
  targetTitle: Schema.NullOr(TrimmedNonEmptyString),
  outcome: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});
export type ThreadsWorkLogEntry = typeof ThreadsWorkLogEntry.Type;

/** How many artifact rows a thread holds, split the way `thread_artifacts` groups them. */
export const ThreadsArtifactCounts = Schema.Struct({
  outputs: NonNegativeInt,
  sources: NonNegativeInt,
});
export type ThreadsArtifactCounts = typeof ThreadsArtifactCounts.Type;

export const ThreadsSummariesResult = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
  state: ThreadsThreadState,
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  /** The assistant's final message of the latest turn, when it has one. */
  latestAssistantText: Schema.NullOr(Schema.String),
  latestAssistantTruncated: Schema.Boolean,
  latestWorkspaceState: Schema.NullOr(ThreadsWorkspaceState),
  /** Newest first. */
  taskCompletions: Schema.Array(ThreadsTaskCompletion),
  /** Newest first. */
  workLog: Schema.Array(ThreadsWorkLogEntry),
  /** Read the rows themselves with `thread_artifacts`. */
  artifactCounts: ThreadsArtifactCounts,
});
export type ThreadsSummariesResult = typeof ThreadsSummariesResult.Type;

export const ThreadsArtifactsInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread whose artifacts to read." }),
  pinnedOnly: Schema.optional(
    Schema.Boolean.annotate({ description: "Only rows the user pinned. Defaults to false." }),
  ),
});
export type ThreadsArtifactsInput = typeof ThreadsArtifactsInput.Type;

export const ThreadsArtifactsResult = Schema.Struct({
  threadId: ThreadId,
  /** What the thread produced: files it changed, previews it opened, pull requests. Pinned first, then newest first. */
  outputs: Schema.Array(ThreadArtifact),
  /** What the thread consulted: files it read, pages it fetched, searches, MCP tools, skills, subagents. Pinned first, then newest first. */
  sources: Schema.Array(ThreadArtifact),
  counts: ThreadsArtifactCounts,
});
export type ThreadsArtifactsResult = typeof ThreadsArtifactsResult.Type;

export const ThreadsSummariesBatchResult = Schema.Struct({
  /** In the same order as the requested `threadIds`. */
  summaries: Schema.Array(ThreadsSummariesResult),
});
export type ThreadsSummariesBatchResult = typeof ThreadsSummariesBatchResult.Type;

export const ThreadsSummariesToolResult = Schema.Union([
  ThreadsSummariesResult,
  ThreadsSummariesBatchResult,
]);
export type ThreadsSummariesToolResult = typeof ThreadsSummariesToolResult.Type;

export const ThreadsThreadTargetInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to act on." }),
});
export type ThreadsThreadTargetInput = typeof ThreadsThreadTargetInput.Type;

export const EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS = {
  threadForward:
    "Send a message to another thread as a new user turn. The receiving thread has none of your conversation or context: write a self-contained brief with the goal and definition of done, relevant facts and decisions, repo/branch/worktree, constraints, and how to report back. When relaying the user's own words or decision, keep them verbatim and say so. When called from a P3 thread, that thread is recorded as the origin and shown as 'via <thread title>'.",
  threadCreate:
    "Start a new thread with a first user turn. The receiving thread has none of your conversation or context: write a self-contained brief with the goal and definition of done, relevant facts and decisions, repo/branch/worktree, constraints, and how to report back. When relaying the user's own words or decision, keep them verbatim and say so. When called from a P3 thread, that thread is recorded as the origin and shown as 'via <thread title>'.",
  threadForwardText:
    "Self-contained brief for the receiving thread: include the goal and definition of done, relevant facts and decisions, repo/branch/worktree, constraints, and how to report back. Keep the user's own words or decision verbatim when relaying them, and say so.",
  threadCreateText:
    "Self-contained brief for the new thread: include the goal and definition of done, relevant facts and decisions, repo/branch/worktree, constraints, and how to report back. Keep the user's own words or decision verbatim when relaying them, and say so.",
} as const;

export const ThreadsForwardInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread that should receive the message." }),
  text: TrimmedNonEmptyString.annotate({
    description: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.threadForwardText,
  }),
});
export type ThreadsForwardInput = typeof ThreadsForwardInput.Type;

export const ThreadsCreateThreadInput = Schema.Struct({
  text: TrimmedNonEmptyString.annotate({
    description: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.threadCreateText,
  }),
  title: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Optional short title. Defaults to the first line of the message.",
    }),
  ),
  projectId: Schema.optional(
    ProjectId.annotate({
      description:
        "Project to create the thread in. Defaults to the calling thread's project; required when the caller is not a thread (see project_list).",
    }),
  ),
  runtimeMode: Schema.optional(
    RuntimeMode.annotate({
      description:
        "Permission mode for the new thread. Defaults to the calling thread's mode, or the server default when the caller is not a thread.",
    }),
  ),
  modelSelection: Schema.optional(
    ModelSelection.annotate({
      description:
        "Provider instance and model to run the new thread on, e.g. { instanceId, model }. Overrides the project default; omit to use it.",
    }),
  ),
  interactionMode: Schema.optional(
    ProviderInteractionMode.annotate({
      description:
        '"plan" starts the thread in plan mode, so it proposes a plan before touching anything. Defaults to "default".',
    }),
  ),
  branch: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Git branch the new thread should work on. Defaults to none.",
    }),
  ),
  worktreePath: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Absolute path of an existing worktree to run the new thread in. Defaults to the project root.",
    }),
  ),
});
export type ThreadsCreateThreadInput = typeof ThreadsCreateThreadInput.Type;

export const ThreadsUpdateInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to change." }),
  title: Schema.optional(TrimmedNonEmptyString.annotate({ description: "New title." })),
  modelSelection: Schema.optional(
    ModelSelection.annotate({
      description:
        "Provider instance and model for the thread's next turns, e.g. { instanceId, model }. Takes effect on the next turn.",
    }),
  ),
  runtimeMode: Schema.optional(
    RuntimeMode.annotate({ description: "Permission mode for the thread's next turns." }),
  ),
  settled: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "true moves the thread to the settled shelf (done, nothing pending); false brings it back to active.",
    }),
  ),
  archived: Schema.optional(
    Schema.Boolean.annotate({
      description: "true archives the thread; false restores an archived thread.",
    }),
  ),
  interactionMode: Schema.optional(
    ProviderInteractionMode.annotate({
      description:
        'Interaction mode for the thread\'s next turns: "plan" makes it propose a plan first, "default" lets it act.',
    }),
  ),
  regenerateTitle: Schema.optional(
    Schema.Literal(true).annotate({
      description:
        "true asks the server to re-derive the title from the conversation. Cannot be combined with `title`.",
    }),
  ),
  icon: Schema.optional(
    SubagentIconName.annotate({
      description: "Sidebar icon for the thread, from the shared icon allowlist.",
    }),
  ),
  branch: Schema.optional(
    Schema.NullOr(TrimmedNonEmptyString).annotate({
      description: "Git branch the thread works on; null clears it.",
    }),
  ),
  worktreePath: Schema.optional(
    Schema.NullOr(TrimmedNonEmptyString).annotate({
      description: "Worktree the thread runs in; null clears it back to the project root.",
    }),
  ),
  pinned: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "true pins the thread to the top of the sidebar; false unpins it. Use thread_pin_reorder to move a pinned thread.",
    }),
  ),
  snoozedUntil: Schema.optional(
    Schema.NullOr(
      IsoDateTime.annotate({
        description:
          "ISO timestamp to snooze the thread until (it hides from the active list until then); null wakes it now.",
      }),
    ),
  ),
});
export type ThreadsUpdateInput = typeof ThreadsUpdateInput.Type;

export const ThreadsRespondInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread that asked." }),
  requestId: Schema.optional(
    ApprovalRequestId.annotate({
      description:
        "The pending approval or question id, from thread_status.pendingRequests. May be omitted when the thread has exactly one pending request.",
    }),
  ),
  decision: Schema.optional(
    ProviderApprovalDecision.annotate({
      description: "For approvals: the user's decision, exactly as they gave it.",
    }),
  ),
  answers: Schema.optional(
    ProviderUserInputAnswers.annotate({
      description: "For questions: the user's answers keyed by question id.",
    }),
  ),
});
export type ThreadsRespondInput = typeof ThreadsRespondInput.Type;

export const ThreadsSupervisionPolicyInput = Schema.Struct({
  idleThresholdMs: Schema.optional(PositiveInt),
  maxSessionRestarts: Schema.optional(NonNegativeInt),
  maxFailuresPerStep: Schema.optional(PositiveInt),
});
export type ThreadsSupervisionPolicyInput = typeof ThreadsSupervisionPolicyInput.Type;

export const ThreadsSuperviseInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to keep alive." }),
  policy: Schema.optional(
    ThreadsSupervisionPolicyInput.annotate({
      description: "Overrides for the default policy. Omit to use the defaults.",
    }),
  ),
});
export type ThreadsSuperviseInput = typeof ThreadsSuperviseInput.Type;

export const ThreadsListenInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to wait on." }),
  timeoutMs: Schema.optional(
    PositiveInt.annotate({
      description:
        "How long to wait before returning `timeout` so the caller can call again. Defaults to the server maximum.",
    }),
  ),
});
export type ThreadsListenInput = typeof ThreadsListenInput.Type;

/**
 * `confirm` on the destructive tools. Spelled as a literal `true` so a model
 * cannot delete anything by passing the id alone, and so the refusal shows up
 * as a schema error naming the field.
 */
const ThreadsConfirmField = Schema.Literal(true).annotate({
  description: "Must be exactly true. This action cannot be undone.",
});

export const ThreadsInterruptInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread whose running turn should stop." }),
  turnId: Schema.optional(
    TurnId.annotate({
      description:
        "Only interrupt this turn, so a turn that already finished is not mistaken for the current one. Defaults to whatever is running.",
    }),
  ),
});
export type ThreadsInterruptInput = typeof ThreadsInterruptInput.Type;

export const ThreadsDeleteThreadInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to delete, permanently." }),
  confirm: ThreadsConfirmField,
});
export type ThreadsDeleteThreadInput = typeof ThreadsDeleteThreadInput.Type;

export const ThreadsPinInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to pin." }),
  orderKey: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Slot in the pinned order. Pinned threads sort by plain string comparison of these keys. Omit to let the pinned block fall back to creation order.",
    }),
  ),
});
export type ThreadsPinInput = typeof ThreadsPinInput.Type;

export const ThreadsPinReorderInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The pinned thread to move." }),
  orderKey: TrimmedNonEmptyString.annotate({
    description:
      "The thread's new slot: a key that sorts (plain string comparison) between the two threads it should land between. Only this thread's key changes.",
  }),
});
export type ThreadsPinReorderInput = typeof ThreadsPinReorderInput.Type;

export const ThreadsSnoozeInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to snooze." }),
  snoozedUntil: IsoDateTime.annotate({
    description:
      "ISO timestamp to snooze until, e.g. 2026-09-10T09:00:00.000Z. The thread hides from the active list until then.",
  }),
});
export type ThreadsSnoozeInput = typeof ThreadsSnoozeInput.Type;

export const ThreadsSearchInput = Schema.Struct({
  query: TrimmedString.check(Schema.isMinLength(2), Schema.isMaxLength(200)).annotate({
    description: "Text to look for in thread titles, user messages and assistant replies.",
  }),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })).annotate({
      description: "Matches to return, at most 50. Defaults to the server's own default.",
    }),
  ),
});
export type ThreadsSearchInput = typeof ThreadsSearchInput.Type;

export const ThreadsSearchResult = Schema.Struct({
  /**
   * One row per matching thread, with the snippet that matched. Follow up with
   * `thread_detail` or `thread_transcript` for the thread itself.
   */
  matches: Schema.Array(OrchestrationThreadSearchMatch),
});
export type ThreadsSearchResult = typeof ThreadsSearchResult.Type;

/**
 * Which checkpoint range to diff. Exactly one of the three forms:
 *
 * - `turnCount` alone: what that one turn changed (`turnCount - 1` → `turnCount`).
 * - `fromTurnCount` + `toTurnCount`: that explicit range.
 * - `full: true` with `toTurnCount` (or `turnCount`): the thread's whole
 *   change set, turn 0 → that turn.
 */
export const ThreadsDiffInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to diff." }),
  turnCount: Schema.optional(
    PositiveInt.annotate({
      description:
        "Diff just this turn: the change between checkpoint turnCount - 1 and checkpoint turnCount. With `full: true`, the end of the range instead.",
    }),
  ),
  fromTurnCount: Schema.optional(
    NonNegativeInt.annotate({
      description:
        "Start of an explicit checkpoint range; 0 is the thread's starting state. Pass with toTurnCount, and not with turnCount or full.",
    }),
  ),
  toTurnCount: Schema.optional(
    NonNegativeInt.annotate({ description: "End of the range. Pass with fromTurnCount or full." }),
  ),
  full: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "true diffs everything the thread changed, from turn 0 through toTurnCount (or turnCount). Do not pass fromTurnCount with it.",
    }),
  ),
  ignoreWhitespace: Schema.optional(
    Schema.Boolean.annotate({ description: "Ignore whitespace-only changes. Defaults to true." }),
  ),
  maxChars: Schema.optional(
    PositiveInt.annotate({
      description:
        "Truncate the patch to this many characters so one diff cannot swamp your context. Defaults to 20000.",
    }),
  ),
});
export type ThreadsDiffInput = typeof ThreadsDiffInput.Type;

export const ThreadsDiffResult = Schema.Struct({
  threadId: ThreadId,
  /** The range actually diffed, after the input form was resolved. */
  fromTurnCount: NonNegativeInt,
  toTurnCount: NonNegativeInt,
  /** true when this is the thread's whole change set rather than a range. */
  full: Schema.Boolean,
  /** Unified diff. Empty when nothing changed in the range. */
  diff: Schema.String,
  /** true when the patch was cut at `maxChars`; narrow the range to see the rest. */
  truncated: Schema.Boolean,
});
export type ThreadsDiffResult = typeof ThreadsDiffResult.Type;

export const ThreadsRevertInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to roll back." }),
  turnCount: NonNegativeInt.annotate({
    description:
      "Restore the workspace to this turn's checkpoint. 0 is the state the thread started from. Later turns' file changes are discarded.",
  }),
  confirm: ThreadsConfirmField,
});
export type ThreadsRevertInput = typeof ThreadsRevertInput.Type;

export const ThreadsCreateProjectInput = Schema.Struct({
  title: TrimmedNonEmptyString.annotate({
    description: "Project name, as it should read in the sidebar.",
  }),
  workspaceRoot: TrimmedNonEmptyString.annotate({
    description: "Absolute path of the directory the project is rooted at.",
  }),
  createWorkspaceRootIfMissing: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "true creates the directory when it does not exist. Defaults to false, which fails instead.",
    }),
  ),
  defaultModelSelection: Schema.optional(
    ModelSelection.annotate({
      description:
        "Model new threads in this project start on, e.g. { instanceId, model }. Without one, thread_create has to be given a modelSelection.",
    }),
  ),
});
export type ThreadsCreateProjectInput = typeof ThreadsCreateProjectInput.Type;

export const ThreadsUpdateProjectInput = Schema.Struct({
  projectId: ProjectId.annotate({ description: "The project to change." }),
  title: Schema.optional(TrimmedNonEmptyString.annotate({ description: "New project name." })),
  workspaceRoot: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Absolute path of the directory the project is rooted at.",
    }),
  ),
  defaultModelSelection: Schema.optional(
    Schema.NullOr(ModelSelection).annotate({
      description: "Default model for new threads; null clears it.",
    }),
  ),
  defaultThreadEnvMode: Schema.optional(
    Schema.NullOr(ThreadEnvMode).annotate({
      description:
        'Where new threads run by default: "local" in the project root, "worktree" in a fresh worktree. null clears the override.',
    }),
  ),
  faviconPath: Schema.optional(
    Schema.NullOr(ProjectFaviconPath).annotate({
      description: "Project-relative path to the icon shown in the sidebar; null clears it.",
    }),
  ),
  scripts: Schema.optional(
    Schema.Array(ProjectScript).annotate({
      description:
        "The project's full script list, replacing what is there. Read the current list from project_list first.",
    }),
  ),
});
export type ThreadsUpdateProjectInput = typeof ThreadsUpdateProjectInput.Type;

export const ThreadsDeleteProjectInput = Schema.Struct({
  projectId: ProjectId.annotate({ description: "The project to delete, permanently." }),
  force: Schema.optional(
    Schema.Boolean.annotate({
      description: "true deletes the project even when it still has threads.",
    }),
  ),
  confirm: ThreadsConfirmField,
});
export type ThreadsDeleteProjectInput = typeof ThreadsDeleteProjectInput.Type;

/** Every mutation returns the sequence of the event it produced. */
export const ThreadsMutationResult = Schema.Struct({
  threadId: ThreadId,
  sequence: NonNegativeInt,
});
export type ThreadsMutationResult = typeof ThreadsMutationResult.Type;

/** Every project mutation returns the sequence of the event it produced. */
export const ThreadsProjectMutationResult = Schema.Struct({
  projectId: ProjectId,
  sequence: NonNegativeInt,
});
export type ThreadsProjectMutationResult = typeof ThreadsProjectMutationResult.Type;

export const ThreadsCreateProjectResult = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  /** The normalized absolute root the server settled on. */
  workspaceRoot: TrimmedNonEmptyString,
  sequence: NonNegativeInt,
});
export type ThreadsCreateProjectResult = typeof ThreadsCreateProjectResult.Type;

export const ThreadsForwardResult = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  sequence: NonNegativeInt,
});
export type ThreadsForwardResult = typeof ThreadsForwardResult.Type;

export const ThreadsCreateThreadResult = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
  messageId: MessageId,
  sequence: NonNegativeInt,
});
export type ThreadsCreateThreadResult = typeof ThreadsCreateThreadResult.Type;

export const ThreadsListenResult = Schema.Struct({
  threadId: ThreadId,
  milestone: ThreadsMilestone,
  /**
   * One human-readable line, e.g. `finished — "Update README"`. A listener
   * running with thinking off reports this verbatim instead of restating the
   * status record.
   */
  summary: TrimmedNonEmptyString,
  status: ThreadsThreadStatus,
  waitedMs: NonNegativeInt,
});
export type ThreadsListenResult = typeof ThreadsListenResult.Type;

/**
 * Work log the Threads tools leave on the originating thread: one activity
 * per thing it did to another thread. The UI derives "dispatched by",
 * "watched by", "forwarded" and the chat's quiet work-log rows from these, so
 * neither side polls. `listen.started`/`listen.ended` pair up by `listenId`;
 * a started row with no ended row is a listener still attached.
 */
export const EXOWATT_THREADS_ACTIVITY_KINDS = {
  dispatched: "command-center.dispatched",
  forwarded: "command-center.forwarded",
  responded: "command-center.responded",
  supervising: "command-center.supervising",
  released: "command-center.released",
  unsupervised: "command-center.unsupervised",
  listenStarted: "command-center.listen.started",
  listenEnded: "command-center.listen.ended",
} as const;
export type ExowattThreadsActivityKind =
  (typeof EXOWATT_THREADS_ACTIVITY_KINDS)[keyof typeof EXOWATT_THREADS_ACTIVITY_KINDS];

/** How a `thread_listen` call ended: a milestone, or the call was cut off. */
export const ThreadsListenOutcome = Schema.Union([ThreadsMilestone, Schema.Literal("interrupted")]);
export type ThreadsListenOutcome = typeof ThreadsListenOutcome.Type;

export const ThreadsWorkLogPayload = Schema.Struct({
  targetThreadId: ThreadId,
  targetTitle: TrimmedNonEmptyString,
  /** `forwarded`: the message that landed on the target. */
  messageId: Schema.optional(MessageId),
  /** `responded`: what kind of request was answered. */
  requestKind: Schema.optional(Schema.Literals(["approval", "question"])),
  /** `listen.*`: pairs a started row with its ended row. */
  listenId: Schema.optional(TrimmedNonEmptyString),
  /** `listen.ended`: why the listener let go. */
  outcome: Schema.optional(ThreadsListenOutcome),
});
export type ThreadsWorkLogPayload = typeof ThreadsWorkLogPayload.Type;

export const ThreadsToolName = Schema.Literals([
  "project_list",
  "project_create",
  "project_update",
  "project_delete",
  "thread_list",
  "thread_search",
  "thread_status",
  "thread_detail",
  "thread_transcript",
  "thread_summaries",
  "thread_artifacts",
  "thread_diff",
  "thread_forward",
  "thread_create",
  "thread_update",
  "thread_respond",
  "thread_interrupt",
  "thread_stop",
  "thread_delete",
  "thread_pin",
  "thread_unpin",
  "thread_pin_reorder",
  "thread_snooze",
  "thread_unsnooze",
  "thread_revert",
  "thread_supervise",
  "thread_release",
  "thread_unsupervise",
  "thread_listen",
]);
export type ThreadsToolName = typeof ThreadsToolName.Type;

// Keep the legacy runtime discriminator so errors created through either the
// Threads name or the deprecated CommandCenter alias remain decodable.
export class ThreadsToolError extends Schema.TaggedError<ThreadsToolError>()(
  "CommandCenterToolError",
  {
    tool: ThreadsToolName,
    threadId: Schema.NullOr(ThreadId),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `${this.tool} failed${this.threadId ? ` for thread ${this.threadId}` : ""}: ${this.detail}`;
  }
}

// Backwards-compatible aliases for downstream forks. Remove after one release.
/** @deprecated Use EXOWATT_THREADS_MCP_CAPABILITY. */
export const EXOWATT_COMMAND_CENTER_MCP_CAPABILITY = EXOWATT_THREADS_MCP_CAPABILITY;
/** @deprecated Use EXOWATT_THREADS_ACTIVITY_KINDS. */
export const EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS = EXOWATT_THREADS_ACTIVITY_KINDS;

/** @deprecated Use ThreadsThreadState. */
export const CommandCenterThreadState = ThreadsThreadState;
export type CommandCenterThreadState = ThreadsThreadState;
/** @deprecated Use ThreadsMilestone. */
export const CommandCenterMilestone = ThreadsMilestone;
export type CommandCenterMilestone = ThreadsMilestone;
/** @deprecated Use ThreadsPendingRequest. */
export const CommandCenterPendingRequest = ThreadsPendingRequest;
export type CommandCenterPendingRequest = ThreadsPendingRequest;
/** @deprecated Use ThreadsWorkspaceState. */
export const CommandCenterWorkspaceState = ThreadsWorkspaceState;
export type CommandCenterWorkspaceState = ThreadsWorkspaceState;
/** @deprecated Use ThreadsThreadSummary. */
export const CommandCenterThreadSummary = ThreadsThreadSummary;
export type CommandCenterThreadSummary = ThreadsThreadSummary;
/** @deprecated Use ThreadsThreadStatus. */
export const CommandCenterThreadStatus = ThreadsThreadStatus;
export type CommandCenterThreadStatus = ThreadsThreadStatus;
/** @deprecated Use ThreadsThreadDetail. */
export const CommandCenterThreadDetail = ThreadsThreadDetail;
export type CommandCenterThreadDetail = ThreadsThreadDetail;
/** @deprecated Use ThreadsProject. */
export const CommandCenterProject = ThreadsProject;
export type CommandCenterProject = ThreadsProject;
/** @deprecated Use ThreadsProjectListResult. */
export const CommandCenterProjectListResult = ThreadsProjectListResult;
export type CommandCenterProjectListResult = ThreadsProjectListResult;
/** @deprecated Use ThreadsThreadListInput. */
export const CommandCenterThreadListInput = ThreadsThreadListInput;
export type CommandCenterThreadListInput = ThreadsThreadListInput;
/** @deprecated Use ThreadsThreadListResult. */
export const CommandCenterThreadListResult = ThreadsThreadListResult;
export type CommandCenterThreadListResult = ThreadsThreadListResult;
/** @deprecated Use ThreadsTranscriptInput. */
export const CommandCenterTranscriptInput = ThreadsTranscriptInput;
export type CommandCenterTranscriptInput = ThreadsTranscriptInput;
/** @deprecated Use ThreadsTranscriptMessage. */
export const CommandCenterTranscriptMessage = ThreadsTranscriptMessage;
export type CommandCenterTranscriptMessage = ThreadsTranscriptMessage;
/** @deprecated Use ThreadsTranscriptResult. */
export const CommandCenterTranscriptResult = ThreadsTranscriptResult;
export type CommandCenterTranscriptResult = ThreadsTranscriptResult;
/** @deprecated Use ThreadsSummariesInput. */
export const CommandCenterSummariesInput = ThreadsSummariesInput;
export type CommandCenterSummariesInput = ThreadsSummariesInput;
/** @deprecated Use ThreadsTaskCompletion. */
export const CommandCenterTaskCompletion = ThreadsTaskCompletion;
export type CommandCenterTaskCompletion = ThreadsTaskCompletion;
/** @deprecated Use ThreadsWorkLogEntry. */
export const CommandCenterWorkLogEntry = ThreadsWorkLogEntry;
export type CommandCenterWorkLogEntry = ThreadsWorkLogEntry;
/** @deprecated Use ThreadsSummariesResult. */
export const CommandCenterSummariesResult = ThreadsSummariesResult;
export type CommandCenterSummariesResult = ThreadsSummariesResult;
/** @deprecated Use ThreadsThreadTargetInput. */
export const CommandCenterThreadTargetInput = ThreadsThreadTargetInput;
export type CommandCenterThreadTargetInput = ThreadsThreadTargetInput;
/** @deprecated Use ThreadsForwardInput. */
export const CommandCenterForwardInput = ThreadsForwardInput;
export type CommandCenterForwardInput = ThreadsForwardInput;
/** @deprecated Use ThreadsCreateThreadInput. */
export const CommandCenterCreateThreadInput = ThreadsCreateThreadInput;
export type CommandCenterCreateThreadInput = ThreadsCreateThreadInput;
/** @deprecated Use ThreadsUpdateInput. */
export const CommandCenterUpdateInput = ThreadsUpdateInput;
export type CommandCenterUpdateInput = ThreadsUpdateInput;
/** @deprecated Use ThreadsRespondInput. */
export const CommandCenterRespondInput = ThreadsRespondInput;
export type CommandCenterRespondInput = ThreadsRespondInput;
/** @deprecated Use ThreadsSupervisionPolicyInput. */
export const CommandCenterSupervisionPolicyInput = ThreadsSupervisionPolicyInput;
export type CommandCenterSupervisionPolicyInput = ThreadsSupervisionPolicyInput;
/** @deprecated Use ThreadsSuperviseInput. */
export const CommandCenterSuperviseInput = ThreadsSuperviseInput;
export type CommandCenterSuperviseInput = ThreadsSuperviseInput;
/** @deprecated Use ThreadsListenInput. */
export const CommandCenterListenInput = ThreadsListenInput;
export type CommandCenterListenInput = ThreadsListenInput;
/** @deprecated Use ThreadsInterruptInput. */
export const CommandCenterInterruptInput = ThreadsInterruptInput;
export type CommandCenterInterruptInput = ThreadsInterruptInput;
/** @deprecated Use ThreadsDeleteThreadInput. */
export const CommandCenterDeleteThreadInput = ThreadsDeleteThreadInput;
export type CommandCenterDeleteThreadInput = ThreadsDeleteThreadInput;
/** @deprecated Use ThreadsPinInput. */
export const CommandCenterPinInput = ThreadsPinInput;
export type CommandCenterPinInput = ThreadsPinInput;
/** @deprecated Use ThreadsPinReorderInput. */
export const CommandCenterPinReorderInput = ThreadsPinReorderInput;
export type CommandCenterPinReorderInput = ThreadsPinReorderInput;
/** @deprecated Use ThreadsSnoozeInput. */
export const CommandCenterSnoozeInput = ThreadsSnoozeInput;
export type CommandCenterSnoozeInput = ThreadsSnoozeInput;
/** @deprecated Use ThreadsSearchInput. */
export const CommandCenterSearchInput = ThreadsSearchInput;
export type CommandCenterSearchInput = ThreadsSearchInput;
/** @deprecated Use ThreadsSearchResult. */
export const CommandCenterSearchResult = ThreadsSearchResult;
export type CommandCenterSearchResult = ThreadsSearchResult;
/** @deprecated Use ThreadsDiffInput. */
export const CommandCenterDiffInput = ThreadsDiffInput;
export type CommandCenterDiffInput = ThreadsDiffInput;
/** @deprecated Use ThreadsDiffResult. */
export const CommandCenterDiffResult = ThreadsDiffResult;
export type CommandCenterDiffResult = ThreadsDiffResult;
/** @deprecated Use ThreadsRevertInput. */
export const CommandCenterRevertInput = ThreadsRevertInput;
export type CommandCenterRevertInput = ThreadsRevertInput;
/** @deprecated Use ThreadsCreateProjectInput. */
export const CommandCenterCreateProjectInput = ThreadsCreateProjectInput;
export type CommandCenterCreateProjectInput = ThreadsCreateProjectInput;
/** @deprecated Use ThreadsUpdateProjectInput. */
export const CommandCenterUpdateProjectInput = ThreadsUpdateProjectInput;
export type CommandCenterUpdateProjectInput = ThreadsUpdateProjectInput;
/** @deprecated Use ThreadsDeleteProjectInput. */
export const CommandCenterDeleteProjectInput = ThreadsDeleteProjectInput;
export type CommandCenterDeleteProjectInput = ThreadsDeleteProjectInput;
/** @deprecated Use ThreadsMutationResult. */
export const CommandCenterMutationResult = ThreadsMutationResult;
export type CommandCenterMutationResult = ThreadsMutationResult;
/** @deprecated Use ThreadsProjectMutationResult. */
export const CommandCenterProjectMutationResult = ThreadsProjectMutationResult;
export type CommandCenterProjectMutationResult = ThreadsProjectMutationResult;
/** @deprecated Use ThreadsCreateProjectResult. */
export const CommandCenterCreateProjectResult = ThreadsCreateProjectResult;
export type CommandCenterCreateProjectResult = ThreadsCreateProjectResult;
/** @deprecated Use ThreadsForwardResult. */
export const CommandCenterForwardResult = ThreadsForwardResult;
export type CommandCenterForwardResult = ThreadsForwardResult;
/** @deprecated Use ThreadsCreateThreadResult. */
export const CommandCenterCreateThreadResult = ThreadsCreateThreadResult;
export type CommandCenterCreateThreadResult = ThreadsCreateThreadResult;
/** @deprecated Use ThreadsListenResult. */
export const CommandCenterListenResult = ThreadsListenResult;
export type CommandCenterListenResult = ThreadsListenResult;
/** @deprecated Use ExowattThreadsActivityKind. */
export type ExowattCommandCenterActivityKind = ExowattThreadsActivityKind;
/** @deprecated Use ThreadsListenOutcome. */
export const CommandCenterListenOutcome = ThreadsListenOutcome;
export type CommandCenterListenOutcome = ThreadsListenOutcome;
/** @deprecated Use ThreadsWorkLogPayload. */
export const CommandCenterWorkLogPayload = ThreadsWorkLogPayload;
export type CommandCenterWorkLogPayload = ThreadsWorkLogPayload;
/** @deprecated Use ThreadsToolName. */
export const CommandCenterToolName = ThreadsToolName;
export type CommandCenterToolName = ThreadsToolName;
/** @deprecated Use ThreadsToolError. */
export const CommandCenterToolError = ThreadsToolError;
export type CommandCenterToolError = ThreadsToolError;
