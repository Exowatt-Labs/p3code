// Exowatt distro: MCP tool contracts for the Command Center relay.
//
// A Command Center thread runs a relay agent (Luna, thinking off) whose only
// job is to pass the user's words and decisions to other threads and to wait
// on them. These schemas describe the `thread_*` tools that agent and its
// listener subagents call back into the P3 server with. They are deliberately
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
} from "./baseSchemas.ts";
import {
  OrchestrationLatestTurn,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  RuntimeMode,
  ThreadSupervision,
} from "./orchestration.ts";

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

export const CommandCenterThreadStatus = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  state: CommandCenterThreadState,
  pendingRequests: Schema.Array(CommandCenterPendingRequest),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  sessionStatus: Schema.NullOr(TrimmedNonEmptyString),
  sessionError: Schema.NullOr(TrimmedNonEmptyString),
  hasPendingApprovals: Schema.Boolean,
  hasPendingUserInput: Schema.Boolean,
  hasActionableProposedPlan: Schema.Boolean,
  supervision: Schema.NullOr(ThreadSupervision),
  updatedAt: IsoDateTime,
}).annotate({
  description:
    "A compact view of one thread: where it stands and whether it is waiting on the user.",
});
export type CommandCenterThreadStatus = typeof CommandCenterThreadStatus.Type;

export const CommandCenterThreadTargetInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread to act on." }),
});
export type CommandCenterThreadTargetInput = typeof CommandCenterThreadTargetInput.Type;

export const CommandCenterForwardInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "The thread that should receive the message." }),
  text: TrimmedNonEmptyString.annotate({
    description: "The user's message, verbatim. Do not summarize, rephrase, or add instructions.",
  }),
});
export type CommandCenterForwardInput = typeof CommandCenterForwardInput.Type;

export const CommandCenterCreateThreadInput = Schema.Struct({
  text: TrimmedNonEmptyString.annotate({
    description: "The user's request, verbatim, as the new thread's first message.",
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
});
export type CommandCenterCreateThreadInput = typeof CommandCenterCreateThreadInput.Type;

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

/** Every mutation returns the sequence of the event it produced. */
export const CommandCenterMutationResult = Schema.Struct({
  threadId: ThreadId,
  sequence: NonNegativeInt,
});
export type CommandCenterMutationResult = typeof CommandCenterMutationResult.Type;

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
  "thread_status",
  "thread_forward",
  "thread_create",
  "thread_respond",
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
