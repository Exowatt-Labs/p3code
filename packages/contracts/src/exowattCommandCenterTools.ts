// Exowatt distro: MCP tool contracts for the Command Center relay.
//
// A Command Center thread runs a relay agent (Luna, thinking off) whose only
// job is to pass the user's words and decisions to other threads and to wait
// on them. These schemas describe the `thread_*` and `project_*` tools that
// agent, its listener subagents, and outside coding agents holding an agent
// token call back into the P3 server with — every thread and project action
// the UI offers. They are deliberately thin: every mutation maps onto one
// existing orchestration command, and every read is a projection of the thread
// shell the UI already renders.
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

/** MCP capability a credential must carry to call the Command Center tools. */
export const EXOWATT_COMMAND_CENTER_MCP_CAPABILITY = "command-center";

/**
 * Phi model option that turns a thread into the Command Center relay. It rides
 * `ModelSelection.options` so it persists with the thread, shows up in the
 * composer's traits picker with no extra UI, and reaches the provider adapter
 * on every session start.
 */
export const EXOWATT_AGENT_PROFILE_OPTION_ID = "agentProfile";
export const ExowattAgentProfile = Schema.Literals(["standard", "relay"]);
export type ExowattAgentProfile = typeof ExowattAgentProfile.Type;
export const EXOWATT_RELAY_AGENT_PROFILE: ExowattAgentProfile = "relay";

/**
 * Where a thread stands from a relay's point of view.
 *
 * - `running`: a turn is in flight (or the session is starting).
 * - `needs-you`: waiting on a human — an approval, a question, or a plan to
 *   accept. The relay surfaces it; it never answers on its own.
 * - `failed`: the latest turn or session errored, or the supervisor gave up
 *   and put the thread on hold.
 * - `finished`: the latest turn completed and nothing is pending.
 * - `idle`: no turn has run yet, or the last one was interrupted.
 * - `archived`: the thread is archived; nothing more will happen.
 */
export const CommandCenterThreadState = Schema.Literals([
  "running",
  "needs-you",
  "failed",
  "finished",
  "idle",
  "archived",
]);
export type CommandCenterThreadState = typeof CommandCenterThreadState.Type;

/** The three states a listener returns on; `timeout` means "still going". */
export const CommandCenterMilestone = Schema.Literals([
  "finished",
  "needs-you",
  "failed",
  "timeout",
]);
export type CommandCenterMilestone = typeof CommandCenterMilestone.Type;

/**
 * One thing a thread is waiting on the user for, in the words the thread
 * used. The relay shows it verbatim and passes the user's answer back with
 * `thread_respond`.
 */
export const CommandCenterPendingRequest = Schema.Struct({
  requestId: ApprovalRequestId,
  kind: Schema.Literals(["approval", "question"]),
  /** What the thread asked: the approval detail or the question text(s). */
  prompt: TrimmedNonEmptyString,
  /** Choices offered, when any; approvals accept `decision`, questions `answers`. */
  options: Schema.Array(TrimmedNonEmptyString),
  /** Question ids to key `answers` by; empty for approvals. */
  questionIds: Schema.Array(TrimmedNonEmptyString),
});
export type CommandCenterPendingRequest = typeof CommandCenterPendingRequest.Type;

/** Latest durable Phi workspace-state recorded for a thread, if Phi supplied one. */
export const CommandCenterWorkspaceState = Schema.Struct({
  endState: Schema.Literals(["complete", "awaiting-human", "mid-work", "blocked-approval"]),
  question: Schema.NullOr(TrimmedNonEmptyString),
  openItems: Schema.Array(TrimmedNonEmptyString),
  feadsEpic: Schema.NullOr(TrimmedNonEmptyString),
  recordedAt: IsoDateTime,
});
export type CommandCenterWorkspaceState = typeof CommandCenterWorkspaceState.Type;

const commandCenterThreadSummaryFields = {
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  state: CommandCenterThreadState,
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  sessionStatus: Schema.NullOr(TrimmedNonEmptyString),
  sessionError: Schema.NullOr(TrimmedNonEmptyString),
  hasPendingApprovals: Schema.Boolean,
  hasPendingUserInput: Schema.Boolean,
  hasActionableProposedPlan: Schema.Boolean,
  supervision: Schema.NullOr(ThreadSupervision),
  updatedAt: IsoDateTime,
} as const;

/** One row of `thread_list`: the status without the (per-thread) pending requests. */
export const CommandCenterThreadSummary = Schema.Struct(commandCenterThreadSummaryFields);
export type CommandCenterThreadSummary = typeof CommandCenterThreadSummary.Type;

export const CommandCenterThreadStatus = Schema.Struct({
  ...commandCenterThreadSummaryFields,
  pendingRequests: Schema.Array(CommandCenterPendingRequest),
  latestWorkspaceState: Schema.NullOr(CommandCenterWorkspaceState),
}).annotate({
  description:
    "A compact view of one thread: where it stands and whether it is waiting on the user.",
});
export type CommandCenterThreadStatus = typeof CommandCenterThreadStatus.Type;

/**
 * Everything the thread header, sidebar row and composer show about one
 * thread, on top of `thread_status`: which model and modes it runs, where it
 * works (branch / worktree / linked PR), and the shelf flags the sidebar
 * sorts by. Read-only companion to `thread_update`.
 */
export const CommandCenterThreadDetail = Schema.Struct({
  ...commandCenterThreadSummaryFields,
  pendingRequests: Schema.Array(CommandCenterPendingRequest),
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
  /** true when the user moved the thread to the settled shelf. */
  settled: Schema.Boolean,
  archived: Schema.Boolean,
  icon: Schema.NullOr(SubagentIconName),
  /** The thread whose agent dispatched this one; null when created by hand. */
  origin: Schema.NullOr(ThreadOrigin),
  createdAt: IsoDateTime,
}).annotate({
  description: "Every field the P3 thread header and sidebar row render for one thread.",
});
export type CommandCenterThreadDetail = typeof CommandCenterThreadDetail.Type;

export const CommandCenterProject = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  defaultModelSelection: Schema.NullOr(ModelSelection),
  updatedAt: IsoDateTime,
});
export type CommandCenterProject = typeof CommandCenterProject.Type;

export const CommandCenterProjectListResult = Schema.Struct({
  projects: Schema.Array(CommandCenterProject),
});
export type CommandCenterProjectListResult = typeof CommandCenterProjectListResult.Type;

export const CommandCenterThreadListInput = Schema.Struct({
  projectId: Schema.optional(
    ProjectId.annotate({ description: "Only threads in this project. Defaults to every project." }),
  ),
  state: Schema.optional(
    Schema.Array(CommandCenterThreadState).annotate({
      description:
        'Only threads in these states, e.g. ["needs-you"]. Defaults to every active state; include `archived` to see archived threads.',
    }),
  ),
  limit: Schema.optional(
    PositiveInt.annotate({
      description: "Most recently updated threads to return. Defaults to 50.",
    }),
  ),
});
export type CommandCenterThreadListInput = typeof CommandCenterThreadListInput.Type;

export const CommandCenterThreadListResult = Schema.Struct({
  threads: Schema.Array(CommandCenterThreadSummary),
  /** Threads that matched before `limit` was applied. */
  total: NonNegativeInt,
});
export type CommandCenterThreadListResult = typeof CommandCenterThreadListResult.Type;

export const CommandCenterTranscriptInput = Schema.Struct({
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
export type CommandCenterTranscriptInput = typeof CommandCenterTranscriptInput.Type;

export const CommandCenterTranscriptMessage = Schema.Struct({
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
export type CommandCenterTranscriptMessage = typeof CommandCenterTranscriptMessage.Type;

export const CommandCenterTranscriptResult = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
  state: CommandCenterThreadState,
  /** Oldest first within the page. */
  messages: Schema.Array(CommandCenterTranscriptMessage),
  page: Schema.Struct({
    /** Pass back as `beforeCursor` for the next older page; null when fully read. */
    beforeCursor: Schema.NullOr(TrimmedNonEmptyString),
    hasMore: Schema.Boolean,
  }),
});
export type CommandCenterTranscriptResult = typeof CommandCenterTranscriptResult.Type;

export const CommandCenterSummariesInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to summarize." }),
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
});
export type CommandCenterSummariesInput = typeof CommandCenterSummariesInput.Type;

/** A subagent / workflow task that finished, with the digest it reported. */
export const CommandCenterTaskCompletion = Schema.Struct({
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
export type CommandCenterTaskCompletion = typeof CommandCenterTaskCompletion.Type;

/** One relay work-log row: what this thread did to another thread. */
export const CommandCenterWorkLogEntry = Schema.Struct({
  kind: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  targetThreadId: Schema.NullOr(ThreadId),
  targetTitle: Schema.NullOr(TrimmedNonEmptyString),
  outcome: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});
export type CommandCenterWorkLogEntry = typeof CommandCenterWorkLogEntry.Type;

export const CommandCenterSummariesResult = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
  state: CommandCenterThreadState,
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  /** The assistant's final message of the latest turn, when it has one. */
  latestAssistantText: Schema.NullOr(Schema.String),
  latestAssistantTruncated: Schema.Boolean,
  latestWorkspaceState: Schema.NullOr(CommandCenterWorkspaceState),
  /** Newest first. */
  taskCompletions: Schema.Array(CommandCenterTaskCompletion),
  /** Newest first. */
  workLog: Schema.Array(CommandCenterWorkLogEntry),
});
export type CommandCenterSummariesResult = typeof CommandCenterSummariesResult.Type;

export const CommandCenterThreadTargetInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to act on." }),
});
export type CommandCenterThreadTargetInput = typeof CommandCenterThreadTargetInput.Type;

/**
 * The relay profile passes the user's words through unchanged; ordinary agents
 * need a self-contained brief because the receiving thread has no caller
 * conversation context. The MCP HTTP layer selects the appropriate wording
 * while these schemas retain the relay contract used by native MCP clients.
 */
export const EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS = {
  relay: {
    threadForward:
      "Send the user's message to another thread as a new user turn. Pass the text verbatim: do not summarize, rephrase, or add instructions of your own. The receiving thread does its own planning.",
    threadCreate:
      "Start a new thread for the user's request and send the request as its first message, verbatim. Optionally pick the model, start it in plan mode, or point it at a branch or worktree; omit those to take the project's defaults. Returns the new thread id; follow up with thread_listen to wait on it.",
    threadForwardText:
      "The user's message, verbatim. Do not summarize, rephrase, or add instructions.",
    threadCreateText: "The user's request, verbatim, as the new thread's first message.",
  },
  coordinator: {
    threadForward:
      "Send a message to another thread as a new user turn. The receiving thread has none of your conversation or context: write a self-contained brief with the goal and definition of done, relevant facts and decisions, repo/branch/worktree, constraints, and how to report back. When relaying the user's own words or decision, keep them verbatim and say so. When called from a P3 thread, that thread is recorded as the origin and shown as 'via <thread title>'.",
    threadCreate:
      "Start a new thread with a first user turn. The receiving thread has none of your conversation or context: write a self-contained brief with the goal and definition of done, relevant facts and decisions, repo/branch/worktree, constraints, and how to report back. When relaying the user's own words or decision, keep them verbatim and say so. When called from a P3 thread, that thread is recorded as the origin and shown as 'via <thread title>'.",
    threadForwardText:
      "Self-contained brief for the receiving thread: include the goal and definition of done, relevant facts and decisions, repo/branch/worktree, constraints, and how to report back. Keep the user's own words or decision verbatim when relaying them, and say so.",
    threadCreateText:
      "Self-contained brief for the new thread: include the goal and definition of done, relevant facts and decisions, repo/branch/worktree, constraints, and how to report back. Keep the user's own words or decision verbatim when relaying them, and say so.",
  },
} as const;

export const CommandCenterForwardInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread that should receive the message." }),
  text: TrimmedNonEmptyString.annotate({
    description: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.relay.threadForwardText,
  }),
});
export type CommandCenterForwardInput = typeof CommandCenterForwardInput.Type;

export const CommandCenterCreateThreadInput = Schema.Struct({
  text: TrimmedNonEmptyString.annotate({
    description: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.relay.threadCreateText,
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
export type CommandCenterCreateThreadInput = typeof CommandCenterCreateThreadInput.Type;

export const CommandCenterUpdateInput = Schema.Struct({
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
export type CommandCenterUpdateInput = typeof CommandCenterUpdateInput.Type;

export const CommandCenterRespondInput = Schema.Struct({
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
export type CommandCenterRespondInput = typeof CommandCenterRespondInput.Type;

export const CommandCenterSupervisionPolicyInput = Schema.Struct({
  idleThresholdMs: Schema.optional(PositiveInt),
  maxSessionRestarts: Schema.optional(NonNegativeInt),
  maxFailuresPerStep: Schema.optional(PositiveInt),
});
export type CommandCenterSupervisionPolicyInput = typeof CommandCenterSupervisionPolicyInput.Type;

export const CommandCenterSuperviseInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to keep alive." }),
  policy: Schema.optional(
    CommandCenterSupervisionPolicyInput.annotate({
      description: "Overrides for the default policy. Omit to use the defaults.",
    }),
  ),
});
export type CommandCenterSuperviseInput = typeof CommandCenterSuperviseInput.Type;

export const CommandCenterListenInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to wait on." }),
  timeoutMs: Schema.optional(
    PositiveInt.annotate({
      description:
        "How long to wait before returning `timeout` so the caller can call again. Defaults to the server maximum.",
    }),
  ),
});
export type CommandCenterListenInput = typeof CommandCenterListenInput.Type;

/**
 * `confirm` on the destructive tools. Spelled as a literal `true` so a model
 * cannot delete anything by passing the id alone, and so the refusal shows up
 * as a schema error naming the field.
 */
const CommandCenterConfirmField = Schema.Literal(true).annotate({
  description: "Must be exactly true. This action cannot be undone.",
});

export const CommandCenterInterruptInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread whose running turn should stop." }),
  turnId: Schema.optional(
    TurnId.annotate({
      description:
        "Only interrupt this turn, so a turn that already finished is not mistaken for the current one. Defaults to whatever is running.",
    }),
  ),
});
export type CommandCenterInterruptInput = typeof CommandCenterInterruptInput.Type;

export const CommandCenterDeleteThreadInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to delete, permanently." }),
  confirm: CommandCenterConfirmField,
});
export type CommandCenterDeleteThreadInput = typeof CommandCenterDeleteThreadInput.Type;

export const CommandCenterPinInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to pin." }),
  orderKey: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Slot in the pinned order. Pinned threads sort by plain string comparison of these keys. Omit to let the pinned block fall back to creation order.",
    }),
  ),
});
export type CommandCenterPinInput = typeof CommandCenterPinInput.Type;

export const CommandCenterPinReorderInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The pinned thread to move." }),
  orderKey: TrimmedNonEmptyString.annotate({
    description:
      "The thread's new slot: a key that sorts (plain string comparison) between the two threads it should land between. Only this thread's key changes.",
  }),
});
export type CommandCenterPinReorderInput = typeof CommandCenterPinReorderInput.Type;

export const CommandCenterSnoozeInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to snooze." }),
  snoozedUntil: IsoDateTime.annotate({
    description:
      "ISO timestamp to snooze until, e.g. 2026-09-10T09:00:00.000Z. The thread hides from the active list until then.",
  }),
});
export type CommandCenterSnoozeInput = typeof CommandCenterSnoozeInput.Type;

export const CommandCenterSearchInput = Schema.Struct({
  query: TrimmedString.check(Schema.isMinLength(2), Schema.isMaxLength(200)).annotate({
    description: "Text to look for in thread titles, user messages and assistant replies.",
  }),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })).annotate({
      description: "Matches to return, at most 50. Defaults to the server's own default.",
    }),
  ),
});
export type CommandCenterSearchInput = typeof CommandCenterSearchInput.Type;

export const CommandCenterSearchResult = Schema.Struct({
  /**
   * One row per matching thread, with the snippet that matched. Follow up with
   * `thread_detail` or `thread_transcript` for the thread itself.
   */
  matches: Schema.Array(OrchestrationThreadSearchMatch),
});
export type CommandCenterSearchResult = typeof CommandCenterSearchResult.Type;

/**
 * Which checkpoint range to diff. Exactly one of the three forms:
 *
 * - `turnCount` alone: what that one turn changed (`turnCount - 1` → `turnCount`).
 * - `fromTurnCount` + `toTurnCount`: that explicit range.
 * - `full: true` with `toTurnCount` (or `turnCount`): the thread's whole
 *   change set, turn 0 → that turn.
 */
export const CommandCenterDiffInput = Schema.Struct({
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
export type CommandCenterDiffInput = typeof CommandCenterDiffInput.Type;

export const CommandCenterDiffResult = Schema.Struct({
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
export type CommandCenterDiffResult = typeof CommandCenterDiffResult.Type;

export const CommandCenterRevertInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to roll back." }),
  turnCount: NonNegativeInt.annotate({
    description:
      "Restore the workspace to this turn's checkpoint. 0 is the state the thread started from. Later turns' file changes are discarded.",
  }),
  confirm: CommandCenterConfirmField,
});
export type CommandCenterRevertInput = typeof CommandCenterRevertInput.Type;

export const CommandCenterCreateProjectInput = Schema.Struct({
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
export type CommandCenterCreateProjectInput = typeof CommandCenterCreateProjectInput.Type;

export const CommandCenterUpdateProjectInput = Schema.Struct({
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
export type CommandCenterUpdateProjectInput = typeof CommandCenterUpdateProjectInput.Type;

export const CommandCenterDeleteProjectInput = Schema.Struct({
  projectId: ProjectId.annotate({ description: "The project to delete, permanently." }),
  force: Schema.optional(
    Schema.Boolean.annotate({
      description: "true deletes the project even when it still has threads.",
    }),
  ),
  confirm: CommandCenterConfirmField,
});
export type CommandCenterDeleteProjectInput = typeof CommandCenterDeleteProjectInput.Type;

/** Every mutation returns the sequence of the event it produced. */
export const CommandCenterMutationResult = Schema.Struct({
  threadId: ThreadId,
  sequence: NonNegativeInt,
});
export type CommandCenterMutationResult = typeof CommandCenterMutationResult.Type;

/** Every project mutation returns the sequence of the event it produced. */
export const CommandCenterProjectMutationResult = Schema.Struct({
  projectId: ProjectId,
  sequence: NonNegativeInt,
});
export type CommandCenterProjectMutationResult = typeof CommandCenterProjectMutationResult.Type;

export const CommandCenterCreateProjectResult = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  /** The normalized absolute root the server settled on. */
  workspaceRoot: TrimmedNonEmptyString,
  sequence: NonNegativeInt,
});
export type CommandCenterCreateProjectResult = typeof CommandCenterCreateProjectResult.Type;

export const CommandCenterForwardResult = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  sequence: NonNegativeInt,
});
export type CommandCenterForwardResult = typeof CommandCenterForwardResult.Type;

export const CommandCenterCreateThreadResult = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
  messageId: MessageId,
  sequence: NonNegativeInt,
});
export type CommandCenterCreateThreadResult = typeof CommandCenterCreateThreadResult.Type;

export const CommandCenterListenResult = Schema.Struct({
  threadId: ThreadId,
  milestone: CommandCenterMilestone,
  /**
   * One human-readable line, e.g. `finished — "Update README"`. A listener
   * running with thinking off reports this verbatim instead of restating the
   * status record.
   */
  summary: TrimmedNonEmptyString,
  status: CommandCenterThreadStatus,
  waitedMs: NonNegativeInt,
});
export type CommandCenterListenResult = typeof CommandCenterListenResult.Type;

/**
 * Work log the Command Center tools leave on the *relay* thread: one activity
 * per thing the relay did to another thread. The UI derives "dispatched by",
 * "watched by", "forwarded" and the chat's quiet work-log rows from these, so
 * neither side polls. `listen.started`/`listen.ended` pair up by `listenId`;
 * a started row with no ended row is a listener still attached.
 */
export const EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS = {
  dispatched: "command-center.dispatched",
  forwarded: "command-center.forwarded",
  responded: "command-center.responded",
  supervising: "command-center.supervising",
  released: "command-center.released",
  unsupervised: "command-center.unsupervised",
  listenStarted: "command-center.listen.started",
  listenEnded: "command-center.listen.ended",
} as const;
export type ExowattCommandCenterActivityKind =
  (typeof EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS)[keyof typeof EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS];

/** How a `thread_listen` call ended: a milestone, or the call was cut off. */
export const CommandCenterListenOutcome = Schema.Union([
  CommandCenterMilestone,
  Schema.Literal("interrupted"),
]);
export type CommandCenterListenOutcome = typeof CommandCenterListenOutcome.Type;

export const CommandCenterWorkLogPayload = Schema.Struct({
  targetThreadId: ThreadId,
  targetTitle: TrimmedNonEmptyString,
  /** `forwarded`: the message that landed on the target. */
  messageId: Schema.optional(MessageId),
  /** `responded`: what kind of request was answered. */
  requestKind: Schema.optional(Schema.Literals(["approval", "question"])),
  /** `listen.*`: pairs a started row with its ended row. */
  listenId: Schema.optional(TrimmedNonEmptyString),
  /** `listen.ended`: why the listener let go. */
  outcome: Schema.optional(CommandCenterListenOutcome),
});
export type CommandCenterWorkLogPayload = typeof CommandCenterWorkLogPayload.Type;

export const CommandCenterToolName = Schema.Literals([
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
export type CommandCenterToolName = typeof CommandCenterToolName.Type;

export class CommandCenterToolError extends Schema.TaggedErrorClass<CommandCenterToolError>()(
  "CommandCenterToolError",
  {
    tool: CommandCenterToolName,
    threadId: Schema.NullOr(ThreadId),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `${this.tool} failed${this.threadId ? ` for thread ${this.threadId}` : ""}: ${this.detail}`;
  }
}
