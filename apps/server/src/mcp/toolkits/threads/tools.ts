// Exowatt distro: the thread MCP toolkit. It is shared by in-app and outside
// coding agents holding a `t3 agent token` session. The read tools return what
// the server already knows. Nothing here runs a model on the user's behalf.
// Tool names are a wire contract; keep them stable.
//
// Between them the tools cover every thread and project action the UI offers,
// so an agent -- outside or in-app -- is never worse off than the sidebar's
// context menu. The ones that destroy work (`thread_delete`, `thread_revert`,
// `project_delete`) take `confirm: true`; the Phi extension exposes the same
// guarded surface, so a coordinated prompt is never one injection away from
// destructive tools.
import {
  ThreadsCreateProjectInput,
  ThreadsCreateProjectResult,
  ThreadsCreateThreadInput,
  ThreadsCreateThreadResult,
  EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS,
  ThreadsDeleteProjectInput,
  ThreadsDeleteThreadInput,
  ThreadsDiffInput,
  ThreadsDiffResult,
  ThreadsForwardInput,
  ThreadsForwardResult,
  ThreadsInterruptInput,
  ThreadsListenInput,
  ThreadsListenResult,
  ThreadsMutationResult,
  ThreadsPinInput,
  ThreadsPinReorderInput,
  ThreadsProjectListResult,
  ThreadsProjectMutationResult,
  ThreadsRespondInput,
  ThreadsRevertInput,
  ThreadsSearchInput,
  ThreadsSearchResult,
  ThreadsSnoozeInput,
  ThreadsArtifactsInput,
  ThreadsArtifactsResult,
  ThreadsSummariesInput,
  ThreadsSummariesToolResult,
  ThreadsSuperviseInput,
  ThreadsThreadDetail,
  ThreadsThreadListInput,
  ThreadsThreadListResult,
  ThreadsThreadStatus,
  ThreadsThreadTargetInput,
  ThreadsToolError,
  ThreadsTranscriptInput,
  ThreadsTranscriptResult,
  ThreadsUpdateInput,
  ThreadsUpdateProjectInput,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/unstable/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as CheckpointDiffQuery from "../../../checkpointing/CheckpointDiffQuery.ts";
import * as OrchestrationEngine from "../../../orchestration/Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  OrchestrationEngine.OrchestrationEngineService,
  ProjectionSnapshotQuery.ProjectionSnapshotQuery,
  // `thread_diff` reads checkpoint patches; `project_create`/`project_update`
  // normalize a workspace root the same way the WebSocket layer does.
  CheckpointDiffQuery.CheckpointDiffQuery,
  WorkspacePaths.WorkspacePaths,
];

export const ProjectListTool = Tool.make("project_list", {
  description:
    "List the projects on this server with their ids and default models. Use the id for thread_create.projectId. Read-only.",
  parameters: Tool.EmptyParams,
  success: ThreadsProjectListResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "List projects")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ProjectCreateTool = Tool.make("project_create", {
  description:
    "Add a project rooted at a directory on this server, so threads can be created in it. Give it a default model unless every thread_create will name one.",
  parameters: ThreadsCreateProjectInput,
  success: ThreadsCreateProjectResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Create project")
  .annotate(Tool.Destructive, false);

export const ProjectUpdateTool = Tool.make("project_update", {
  description:
    "Change a project's settings — everything in the Project Settings dialog: name, workspace root, default model, default thread environment, favicon, and the script list. Pass only the fields to change; `scripts` replaces the whole list, so read it from project_list first.",
  parameters: ThreadsUpdateProjectInput,
  success: ThreadsProjectMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Update project settings")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ProjectDeleteTool = Tool.make("project_delete", {
  description:
    "Delete a project. Destructive and permanent: pass `confirm: true`, and `force: true` when it still has threads. Ask the user first.",
  parameters: ThreadsDeleteProjectInput,
  success: ThreadsProjectMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Delete project")
  .annotate(Tool.Destructive, true);

export const ThreadListTool = Tool.make("thread_list", {
  description:
    'List threads, most recently updated first, with where each stands (running, needs-you, finished, failed, idle, archived). Filter by project and by state; `state: ["needs-you"], includeSettled: false` is what the user must still look at (it drops the threads they already moved to the settled shelf). Every row carries `settled`, `settledAt` and `settledOverride`. Pass a parseable ISO `updatedAfter` to return only threads whose `updatedAt`, latest turn `requestedAt`, or latest turn `completedAt` is strictly newer. The result echoes it, includes `total` and `hasMore`, and provides a `serverTime` read boundary: use that boundary as the next `updatedAfter` only when `hasMore` is false; when true, repeat the same `updatedAfter` with a larger `limit`. Read-only.',
  parameters: ThreadsThreadListInput,
  success: ThreadsThreadListResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "List threads")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadTranscriptTool = Tool.make("thread_transcript", {
  description:
    "Read a thread's messages, one page of turns at a time, newest turns first. Pass `page.beforeCursor` back to read older turns. Read-only.",
  parameters: ThreadsTranscriptInput,
  success: ThreadsTranscriptResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read thread transcript")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadSummariesTool = Tool.make("thread_summaries", {
  description:
    "Read the summaries a thread already produced, without running a model: the assistant's final message of the latest turn, latestWorkspaceState (the latest turn's endState, question, openItems, feadsEpic, and recordedAt; null once another turn starts), the digests its subagents and workflows reported when they finished, and the thread work log of what it did to other threads. Pass exactly one of `threadId` for the existing single-thread response or `threadIds` for `{ summaries: [...] }` in request order; batches accept 1–20 IDs and fail atomically if any thread is missing or archived. pendingRequests remains authoritative for actionable questions. Read-only.",
  parameters: ThreadsSummariesInput,
  success: ThreadsSummariesToolResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Get thread summaries")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadArtifactsTool = Tool.make("thread_artifacts", {
  description:
    "Read what a thread produced and consulted, without running a model. `outputs` are files it changed (from tool calls and turn checkpoints), previews it opened, and pull requests linked to it; `sources` are files it read, pages it fetched, web searches, MCP tools, skills, and subagents. Each row carries how many tool items touched it and when it was first and last seen; pinned rows come first. Pass `pinnedOnly` for the user's shortlist. Read-only.",
  parameters: ThreadsArtifactsInput,
  success: ThreadsArtifactsResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Get thread artifacts")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadStatusTool = Tool.make("thread_status", {
  description:
    "Report where a thread stands: running, finished, needs-you (waiting on the user for an approval, a question, or a plan), failed, idle, or archived. latestWorkspaceState contains the latest turn's endState, question, openItems, feadsEpic, and recordedAt, and is null once another turn starts. `pendingRequests` remains authoritative for actionable questions and lists what it is waiting on, in its own words. Read-only.",
  parameters: ThreadsThreadTargetInput,
  success: ThreadsThreadStatus,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Get thread status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadSearchTool = Tool.make("thread_search", {
  description:
    "Find active threads by text in the title, any user message, or any assistant reply. Matching is case-insensitive, normalizes repeated and Unicode whitespace, and accepts phrases across transcript line breaks. Returns the snippet that matched per thread and identifies the source as title, user, or assistant; follow up with thread_detail or thread_transcript. Read-only.",
  parameters: ThreadsSearchInput,
  success: ThreadsSearchResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Search threads")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadDetailTool = Tool.make("thread_detail", {
  description:
    "Everything about one thread that thread_status leaves out: its model, permission and interaction modes, branch, worktree, linked pull request, whether it is pinned, snoozed, settled or archived, its icon, who dispatched it, and what it is waiting on. Read this before thread_update. Read-only.",
  parameters: ThreadsThreadTargetInput,
  success: ThreadsThreadDetail,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Get thread detail")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadDiffTool = Tool.make("thread_diff", {
  description:
    "Read the code a thread changed, as a unified diff between its turn checkpoints. Pass `turnCount` for one turn, `fromTurnCount` + `toTurnCount` for a range, or `full: true` with `toTurnCount` for everything the thread changed. The patch is truncated at `maxChars` (20000 by default) and says so. Read-only.",
  parameters: ThreadsDiffInput,
  success: ThreadsDiffResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read thread diff")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadForwardTool = Tool.make("thread_forward", {
  description: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.threadForward,
  parameters: ThreadsForwardInput,
  success: ThreadsForwardResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Forward message to thread")
  .annotate(Tool.Destructive, false);

export const ThreadCreateTool = Tool.make("thread_create", {
  description: EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.threadCreate,
  parameters: ThreadsCreateThreadInput,
  success: ThreadsCreateThreadResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Create thread")
  .annotate(Tool.Destructive, false);

export const ThreadUpdateTool = Tool.make("thread_update", {
  description:
    "Change a thread without sending it a message: rename it (or `regenerateTitle: true` to have the server re-derive one), switch its model, permission mode or interaction mode for the next turn, set its icon, branch or worktree, pin or unpin it, snooze it until a time or wake it, settle or unsettle it, archive or restore it. Pass only the fields to change. Does not interrupt a running turn.",
  parameters: ThreadsUpdateInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Update thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadRespondTool = Tool.make("thread_respond", {
  description:
    "Pass the user's answer to a thread that has a real pending approval or question. For an approval pass `decision`; for a question pass `answers` keyed by question id (see thread_status.pendingRequests). `requestId` may be omitted when the thread has exactly one pending request. Phi `awaiting-human` hand-backs have no pending request: use thread_forward to start the next turn with the user's text. Only pass through what the user actually said; never decide for them.",
  parameters: ThreadsRespondInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Respond on the user's behalf")
  .annotate(Tool.Destructive, false);

export const ThreadInterruptTool = Tool.make("thread_interrupt", {
  description:
    "Stop the turn a thread is running, the way the composer's stop button does. The thread keeps its session and history, so it can be sent a new message right after. Pass `turnId` to be sure you are stopping the turn you looked at.",
  parameters: ThreadsInterruptInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Interrupt running turn")
  .annotate(Tool.Destructive, false);

export const ThreadStopTool = Tool.make("thread_stop", {
  description:
    "Shut down a thread's provider session, freeing the model process, without archiving the thread or losing its history. The next message starts a fresh session. Use thread_interrupt to stop just the running turn.",
  parameters: ThreadsThreadTargetInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Stop provider session")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadDeleteTool = Tool.make("thread_delete", {
  description:
    "Delete a thread and its history. Destructive and permanent — there is no undo and no archive to restore from; prefer thread_update with `archived: true`. Pass `confirm: true`. Ask the user first.",
  parameters: ThreadsDeleteThreadInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Delete thread")
  .annotate(Tool.Destructive, true);

export const ThreadPinTool = Tool.make("thread_pin", {
  description:
    "Pin a thread to the top of the sidebar. Pass `orderKey` to place it in the pinned order; omit it to let the block fall back to creation order.",
  parameters: ThreadsPinInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Pin thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadUnpinTool = Tool.make("thread_unpin", {
  description: "Unpin a thread, returning it to the ordinary sidebar list.",
  parameters: ThreadsThreadTargetInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Unpin thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadPinReorderTool = Tool.make("thread_pin_reorder", {
  description:
    "Move an already-pinned thread within the pinned order by writing its `orderKey`. Pinned threads sort by plain string comparison of these keys, so only this thread changes — read the neighbours' keys from thread_detail and pick one that sorts between them.",
  parameters: ThreadsPinReorderInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Reorder pinned thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadSnoozeTool = Tool.make("thread_snooze", {
  description:
    "Hide a thread from the active list until a time you name (`snoozedUntil`, ISO). Nothing is stopped or lost; the thread simply stops asking for attention until then.",
  parameters: ThreadsSnoozeInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Snooze thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadUnsnoozeTool = Tool.make("thread_unsnooze", {
  description: "Wake a snoozed thread now, before its snooze time.",
  parameters: ThreadsThreadTargetInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Wake snoozed thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadRevertTool = Tool.make("thread_revert", {
  description:
    "Roll a thread's workspace back to one of its turn checkpoints, discarding every file change made after it. Destructive: read thread_diff first, pass `confirm: true`, and only when the user asked.",
  parameters: ThreadsRevertInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Revert to checkpoint")
  .annotate(Tool.Destructive, true);

export const ThreadSuperviseTool = Tool.make("thread_supervise", {
  description:
    "Put a thread under server-side supervision so it is nudged if it stalls and restarted once if it crashes. Also releases an existing hold. Quiet by default: nothing is emitted unless something goes wrong.",
  parameters: ThreadsSuperviseInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Supervise thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadReleaseTool = Tool.make("thread_release", {
  description:
    "Release a supervision hold after the user has looked at a thread that failed repeatedly, keeping its current policy. Use only when the user asks.",
  parameters: ThreadsThreadTargetInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Release supervision hold")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadUnsuperviseTool = Tool.make("thread_unsupervise", {
  description: "Stop supervising a thread. Safe to call on a thread that is not supervised.",
  parameters: ThreadsThreadTargetInput,
  success: ThreadsMutationResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Stop supervising thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadListenTool = Tool.make("thread_listen", {
  description:
    "Wait on a thread until it reaches a milestone: finished, needs-you, or failed. Blocks until then or until timeoutMs elapses, in which case it returns `timeout` and you should call it again. Stay attached until a real milestone; do not report progress in between.",
  parameters: ThreadsListenInput,
  success: ThreadsListenResult,
  failure: ThreadsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Wait for thread milestone")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const ThreadsToolkit = Toolkit.make(
  ProjectListTool,
  ProjectCreateTool,
  ProjectUpdateTool,
  ProjectDeleteTool,
  ThreadListTool,
  ThreadSearchTool,
  ThreadStatusTool,
  ThreadDetailTool,
  ThreadTranscriptTool,
  ThreadSummariesTool,
  ThreadArtifactsTool,
  ThreadDiffTool,
  ThreadForwardTool,
  ThreadCreateTool,
  ThreadUpdateTool,
  ThreadRespondTool,
  ThreadInterruptTool,
  ThreadStopTool,
  ThreadDeleteTool,
  ThreadPinTool,
  ThreadUnpinTool,
  ThreadPinReorderTool,
  ThreadSnoozeTool,
  ThreadUnsnoozeTool,
  ThreadRevertTool,
  ThreadSuperviseTool,
  ThreadReleaseTool,
  ThreadUnsuperviseTool,
  ThreadListenTool,
);

/** @deprecated Use ThreadsToolkit. */
export const CommandCenterToolkit = ThreadsToolkit;
