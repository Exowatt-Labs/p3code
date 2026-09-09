// Exowatt distro: the thread MCP toolkit (born as the Command Center relay's).
//
// Two kinds of caller share it: a relay agent acting on other threads without
// planning, and an outside coding agent holding a `t3 agent token` session.
// Descriptions are written for the relay — pass the user's words through,
// wait on threads, surface what needs the user — and the read tools return
// what the server already knows. Nothing here runs a model on the user's
// behalf. Tool names are a wire contract; keep them stable.
//
// Between them the tools cover every thread and project action the UI offers,
// so an outside agent is never worse off than the sidebar's context menu. The
// ones that destroy work or reshape the environment (`thread_delete`,
// `thread_revert`, `project_create`, `project_update`, `project_delete`) are
// gated on an environment session in the handlers: a relay agent reading a
// user's prompt must not be one injection away from them.
import {
  CommandCenterCreateProjectInput,
  CommandCenterCreateProjectResult,
  CommandCenterCreateThreadInput,
  CommandCenterCreateThreadResult,
  CommandCenterDeleteProjectInput,
  CommandCenterDeleteThreadInput,
  CommandCenterDiffInput,
  CommandCenterDiffResult,
  CommandCenterForwardInput,
  CommandCenterForwardResult,
  CommandCenterInterruptInput,
  CommandCenterListenInput,
  CommandCenterListenResult,
  CommandCenterMutationResult,
  CommandCenterPinInput,
  CommandCenterPinReorderInput,
  CommandCenterProjectListResult,
  CommandCenterProjectMutationResult,
  CommandCenterRespondInput,
  CommandCenterRevertInput,
  CommandCenterSearchInput,
  CommandCenterSearchResult,
  CommandCenterSnoozeInput,
  CommandCenterSummariesInput,
  CommandCenterSummariesResult,
  CommandCenterSuperviseInput,
  CommandCenterThreadDetail,
  CommandCenterThreadListInput,
  CommandCenterThreadListResult,
  CommandCenterThreadStatus,
  CommandCenterThreadTargetInput,
  CommandCenterToolError,
  CommandCenterTranscriptInput,
  CommandCenterTranscriptResult,
  CommandCenterUpdateInput,
  CommandCenterUpdateProjectInput,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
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
  parameters: Schema.Struct({}),
  success: CommandCenterProjectListResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "List projects")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ProjectCreateTool = Tool.make("project_create", {
  description:
    "Add a project rooted at a directory on this server, so threads can be created in it. Give it a default model unless every thread_create will name one. Only an outside agent holding an environment session may create projects.",
  parameters: CommandCenterCreateProjectInput,
  success: CommandCenterCreateProjectResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Create project")
  .annotate(Tool.Destructive, false);

export const ProjectUpdateTool = Tool.make("project_update", {
  description:
    "Change a project's settings — everything in the Project Settings dialog: name, workspace root, default model, default thread environment, favicon, and the script list. Pass only the fields to change; `scripts` replaces the whole list, so read it from project_list first. Only an outside agent holding an environment session may change project settings.",
  parameters: CommandCenterUpdateProjectInput,
  success: CommandCenterProjectMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Update project settings")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ProjectDeleteTool = Tool.make("project_delete", {
  description:
    "Delete a project. Destructive and permanent: pass `confirm: true`, and `force: true` when it still has threads. Only an outside agent holding an environment session may delete a project; ask the user first.",
  parameters: CommandCenterDeleteProjectInput,
  success: CommandCenterProjectMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Delete project")
  .annotate(Tool.Destructive, true);

export const ThreadListTool = Tool.make("thread_list", {
  description:
    'List threads, most recently updated first, with where each stands (running, needs-you, finished, failed, idle, archived). Filter by project and by state; `state: ["needs-you"]` is what the user must look at. Read-only.',
  parameters: CommandCenterThreadListInput,
  success: CommandCenterThreadListResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "List threads")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadTranscriptTool = Tool.make("thread_transcript", {
  description:
    "Read a thread's messages, one page of turns at a time, newest turns first. Pass `page.beforeCursor` back to read older turns. Read-only.",
  parameters: CommandCenterTranscriptInput,
  success: CommandCenterTranscriptResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read thread transcript")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadSummariesTool = Tool.make("thread_summaries", {
  description:
    "The summaries a thread already produced, without running a model: the assistant's final message of the latest turn, the digests its subagents and workflows reported when they finished, and the relay work log of what it did to other threads. Read-only.",
  parameters: CommandCenterSummariesInput,
  success: CommandCenterSummariesResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Get thread summaries")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadStatusTool = Tool.make("thread_status", {
  description:
    "Report where a thread stands: running, finished, needs-you (waiting on the user for an approval, a question, or a plan), failed, idle, or archived. `pendingRequests` lists what it is waiting on, in its own words. Read-only.",
  parameters: CommandCenterThreadTargetInput,
  success: CommandCenterThreadStatus,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Get thread status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadSearchTool = Tool.make("thread_search", {
  description:
    "Find threads by text, across titles, the user's messages and the assistant's replies. Returns the snippet that matched per thread; follow up with thread_detail or thread_transcript. Read-only.",
  parameters: CommandCenterSearchInput,
  success: CommandCenterSearchResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Search threads")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadDetailTool = Tool.make("thread_detail", {
  description:
    "Everything about one thread that thread_status leaves out: its model, permission and interaction modes, branch, worktree, linked pull request, whether it is pinned, snoozed, settled or archived, its icon, who dispatched it, and what it is waiting on. Read this before thread_update. Read-only.",
  parameters: CommandCenterThreadTargetInput,
  success: CommandCenterThreadDetail,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Get thread detail")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadDiffTool = Tool.make("thread_diff", {
  description:
    "Read the code a thread changed, as a unified diff between its turn checkpoints. Pass `turnCount` for one turn, `fromTurnCount` + `toTurnCount` for a range, or `full: true` with `toTurnCount` for everything the thread changed. The patch is truncated at `maxChars` (20000 by default) and says so. Read-only.",
  parameters: CommandCenterDiffInput,
  success: CommandCenterDiffResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read thread diff")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadForwardTool = Tool.make("thread_forward", {
  description:
    "Send the user's message to another thread as a new user turn. Pass the text verbatim: do not summarize, rephrase, or add instructions of your own. The receiving thread does its own planning.",
  parameters: CommandCenterForwardInput,
  success: CommandCenterForwardResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Forward message to thread")
  .annotate(Tool.Destructive, false);

export const ThreadCreateTool = Tool.make("thread_create", {
  description:
    "Start a new thread for the user's request and send the request as its first message, verbatim. Optionally pick the model, start it in plan mode, or point it at a branch or worktree; omit those to take the project's defaults. Returns the new thread id; follow up with thread_listen to wait on it.",
  parameters: CommandCenterCreateThreadInput,
  success: CommandCenterCreateThreadResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Create thread")
  .annotate(Tool.Destructive, false);

export const ThreadUpdateTool = Tool.make("thread_update", {
  description:
    "Change a thread without sending it a message: rename it (or `regenerateTitle: true` to have the server re-derive one), switch its model, permission mode or interaction mode for the next turn, set its icon, branch or worktree, pin or unpin it, snooze it until a time or wake it, settle or unsettle it, archive or restore it. Pass only the fields to change. Does not interrupt a running turn.",
  parameters: CommandCenterUpdateInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Update thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadRespondTool = Tool.make("thread_respond", {
  description:
    "Pass the user's answer to a thread that is waiting on them. For an approval pass `decision`; for a question pass `answers` keyed by question id (see thread_status.pendingRequests). `requestId` may be omitted when the thread has exactly one pending request. Only relay what the user actually said; never decide for them.",
  parameters: CommandCenterRespondInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Respond on the user's behalf")
  .annotate(Tool.Destructive, false);

export const ThreadInterruptTool = Tool.make("thread_interrupt", {
  description:
    "Stop the turn a thread is running, the way the composer's stop button does. The thread keeps its session and history, so it can be sent a new message right after. Pass `turnId` to be sure you are stopping the turn you looked at.",
  parameters: CommandCenterInterruptInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Interrupt running turn")
  .annotate(Tool.Destructive, false);

export const ThreadStopTool = Tool.make("thread_stop", {
  description:
    "Shut down a thread's provider session, freeing the model process, without archiving the thread or losing its history. The next message starts a fresh session. Use thread_interrupt to stop just the running turn.",
  parameters: CommandCenterThreadTargetInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Stop provider session")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadDeleteTool = Tool.make("thread_delete", {
  description:
    "Delete a thread and its history. Destructive and permanent — there is no undo and no archive to restore from; prefer thread_update with `archived: true`. Pass `confirm: true`. Only an outside agent holding an environment session may delete a thread; ask the user first.",
  parameters: CommandCenterDeleteThreadInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Delete thread")
  .annotate(Tool.Destructive, true);

export const ThreadPinTool = Tool.make("thread_pin", {
  description:
    "Pin a thread to the top of the sidebar. Pass `orderKey` to place it in the pinned order; omit it to let the block fall back to creation order.",
  parameters: CommandCenterPinInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Pin thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadUnpinTool = Tool.make("thread_unpin", {
  description: "Unpin a thread, returning it to the ordinary sidebar list.",
  parameters: CommandCenterThreadTargetInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Unpin thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadPinReorderTool = Tool.make("thread_pin_reorder", {
  description:
    "Move an already-pinned thread within the pinned order by writing its `orderKey`. Pinned threads sort by plain string comparison of these keys, so only this thread changes — read the neighbours' keys from thread_detail and pick one that sorts between them.",
  parameters: CommandCenterPinReorderInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Reorder pinned thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadSnoozeTool = Tool.make("thread_snooze", {
  description:
    "Hide a thread from the active list until a time you name (`snoozedUntil`, ISO). Nothing is stopped or lost; the thread simply stops asking for attention until then.",
  parameters: CommandCenterSnoozeInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Snooze thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadUnsnoozeTool = Tool.make("thread_unsnooze", {
  description: "Wake a snoozed thread now, before its snooze time.",
  parameters: CommandCenterThreadTargetInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Wake snoozed thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadRevertTool = Tool.make("thread_revert", {
  description:
    "Roll a thread's workspace back to one of its turn checkpoints, discarding every file change made after it. Destructive: read thread_diff first, pass `confirm: true`, and only when the user asked. Only an outside agent holding an environment session may revert.",
  parameters: CommandCenterRevertInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Revert to checkpoint")
  .annotate(Tool.Destructive, true);

export const ThreadSuperviseTool = Tool.make("thread_supervise", {
  description:
    "Put a thread under server-side supervision so it is nudged if it stalls and restarted once if it crashes. Also releases an existing hold. Quiet by default: nothing is emitted unless something goes wrong.",
  parameters: CommandCenterSuperviseInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Supervise thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadReleaseTool = Tool.make("thread_release", {
  description:
    "Release a supervision hold after the user has looked at a thread that failed repeatedly, keeping its current policy. Use only when the user asks.",
  parameters: CommandCenterThreadTargetInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Release supervision hold")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadUnsuperviseTool = Tool.make("thread_unsupervise", {
  description: "Stop supervising a thread. Safe to call on a thread that is not supervised.",
  parameters: CommandCenterThreadTargetInput,
  success: CommandCenterMutationResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Stop supervising thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadListenTool = Tool.make("thread_listen", {
  description:
    "Wait on a thread until it reaches a milestone: finished, needs-you, or failed. Blocks until then or until timeoutMs elapses, in which case it returns `timeout` and you should call it again. Stay attached until a real milestone; do not report progress in between.",
  parameters: CommandCenterListenInput,
  success: CommandCenterListenResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Wait for thread milestone")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const CommandCenterToolkit = Toolkit.make(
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
