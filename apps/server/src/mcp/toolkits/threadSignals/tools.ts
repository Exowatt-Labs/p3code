// Exowatt distro: the experimental thread-signal toolkit behind the
// Orchestrator tab. Tool names are a wire contract; keep them stable.
import {
  ThreadSignalAckInput,
  ThreadSignalAckResult,
  ThreadSignalEmitInput,
  ThreadSignalEmitResult,
  ThreadSignalsListInput,
  ThreadSignalsListResult,
  ThreadSignalsToolError,
  ThreadUiRenderInput,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";

import * as ExowattThreadSignalStore from "../../../exowattThreadSignals/ExowattThreadSignalStore.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagement.ThreadManagementService,
  ExowattThreadSignalStore.ExowattThreadSignalStore,
];

const SignalEmitTool = Tool.make("t3_signal_emit", {
  description:
    "Report up to the user's orchestrator at any meaningful step, not just at the end. green = something got done (say what, link the output). yellow = the user must act: a sign-in or unlock, a hands-on task on one of their machines, or an important question you could not answer yourself. red = an error you could not recover from. One crisp line per signal; it lands on your own thread and shows live on the Orchestrator tab.",
  parameters: ThreadSignalEmitInput,
  success: ThreadSignalEmitResult,
  failure: ThreadSignalsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Emit thread signal")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

const ThreadSignalsListTool = Tool.make("t3_thread_signals", {
  description:
    "List the open green/yellow/red signals threads raised (oldest first), to brief the user without reading every thread. Filter by threadId or lane; includeAcked adds recently acked ones.",
  parameters: ThreadSignalsListInput,
  success: ThreadSignalsListResult,
  failure: ThreadSignalsToolError,
  dependencies,
})
  .annotate(Tool.Title, "List thread signals")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const SignalAckTool = Tool.make("t3_signal_ack", {
  description:
    "Ack (close) thread signals once handled: pass ids, or threadId to ack every open signal of that thread. Acked signals leave the Orchestrator tab.",
  parameters: ThreadSignalAckInput,
  success: ThreadSignalAckResult,
  failure: ThreadSignalsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Ack thread signals")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const UiRenderTool = Tool.make("t3_ui_render", {
  description:
    "Show the user a small generated interface instead of a wall of text: a schedule, table, choice card with one recommended pick and a yes button, action list (open/settle/ack), timeline, link/map cards, image tiles, or live signals. It appears as a panel on the Orchestrator tab. In a chat reply, put the same spec in a ```p3-ui fenced block instead. Pull cross-thread facts with t3_thread_signals first and link items to their threads with threadId. Dismissing the panel acks it.",
  parameters: ThreadUiRenderInput,
  success: ThreadSignalEmitResult,
  failure: ThreadSignalsToolError,
  dependencies,
})
  .annotate(Tool.Title, "Render UI panel")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

export const ThreadSignalsToolkit = Toolkit.make(
  SignalEmitTool,
  ThreadSignalsListTool,
  SignalAckTool,
  UiRenderTool,
);
