// Exowatt distro: the thread MCP toolkit (born as the Command Center relay's).
//
// Two kinds of caller share it: a relay agent acting on other threads without
// planning, and an outside coding agent holding a `t3 agent token` session.
// Descriptions are written for the relay — pass the user's words through,
// wait on threads, surface what needs the user — and the read tools return
// what the server already knows. Nothing here runs a model on the user's
// behalf. Tool names are a wire contract; keep them stable.
import {
  CommandCenterCreateThreadInput,
  CommandCenterCreateThreadResult,
  CommandCenterForwardInput,
  CommandCenterForwardResult,
  CommandCenterListenInput,
  CommandCenterListenResult,
  CommandCenterMutationResult,
  CommandCenterProjectListResult,
  CommandCenterRespondInput,
  CommandCenterSummariesInput,
  CommandCenterSummariesResult,
  CommandCenterSuperviseInput,
  CommandCenterThreadListInput,
  CommandCenterThreadListResult,
  CommandCenterThreadStatus,
  CommandCenterThreadTargetInput,
  CommandCenterToolError,
  CommandCenterTranscriptInput,
  CommandCenterTranscriptResult,
  CommandCenterUpdateInput,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/unstable/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestrationEngine from "../../../orchestration/Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  OrchestrationEngine.OrchestrationEngineService,
  ProjectionSnapshotQuery.ProjectionSnapshotQuery,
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
    "Start a new thread for the user's request and send the request as its first message, verbatim. Returns the new thread id; follow up with thread_listen to wait on it.",
  parameters: CommandCenterCreateThreadInput,
  success: CommandCenterCreateThreadResult,
  failure: CommandCenterToolError,
  dependencies,
})
  .annotate(Tool.Title, "Create thread")
  .annotate(Tool.Destructive, false);

export const ThreadUpdateTool = Tool.make("thread_update", {
  description:
    "Change a thread without sending it a message: rename it, switch its model or permission mode for the next turn, settle or unsettle it, archive or restore it. Pass only the fields to change. Does not interrupt a running turn.",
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
  ThreadListTool,
  ThreadStatusTool,
  ThreadTranscriptTool,
  ThreadSummariesTool,
  ThreadForwardTool,
  ThreadCreateTool,
  ThreadUpdateTool,
  ThreadRespondTool,
  ThreadSuperviseTool,
  ThreadReleaseTool,
  ThreadUnsuperviseTool,
  ThreadListenTool,
);
