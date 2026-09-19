// Exowatt distro: handler for the thread-focus toolkit.
//
// The request is one server setting (`exowattThreadFocusRequest`) written
// through the ordinary settings patch, so it streams to every connected
// client with the rest of the server config. `requestedAt` is the generation
// clients key their once-only navigation on, and also lets a client ignore a
// request it only sees long after it was made.
import {
  EXOWATT_THREADS_MCP_CAPABILITY,
  type ThreadFocusInput,
  type ThreadFocusResult,
  ThreadFocusToolError,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectionSnapshotQuery from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { ThreadFocusToolkit } from "./tools.ts";

type Deps =
  | McpInvocationContext.McpInvocationContext
  | ProjectionSnapshotQuery.ProjectionSnapshotQuery
  | ServerSettings.ServerSettingsService;

const toolError = (threadId: ThreadId | null, detail: string) =>
  new ThreadFocusToolError({ tool: "thread_focus", threadId, detail });

const threadFocus = Effect.fn("ThreadFocusToolkit.thread_focus")(function* (
  input: ThreadFocusInput,
): Effect.fn.Return<ThreadFocusResult, ThreadFocusToolError, Deps> {
  const invocation = yield* McpInvocationContext.McpInvocationContext;
  if (!invocation.capabilities.has(EXOWATT_THREADS_MCP_CAPABILITY)) {
    return yield* toolError(
      null,
      `MCP credential does not grant the ${EXOWATT_THREADS_MCP_CAPABILITY} capability`,
    );
  }
  // Refuse unknown or archived threads here rather than sending every client
  // to a page that does not exist.
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const shell = yield* snapshots
    .getThreadShellById(input.threadId)
    .pipe(Effect.mapError((cause) => toolError(input.threadId, cause.message)));
  if (Option.isNone(shell)) {
    return yield* toolError(input.threadId, "thread not found or archived");
  }
  const settings = yield* ServerSettings.ServerSettingsService;
  const requestedAt = DateTime.formatIso(yield* DateTime.now);
  yield* settings
    .updateSettings({ exowattThreadFocusRequest: { threadId: input.threadId, requestedAt } })
    .pipe(Effect.mapError((cause) => toolError(input.threadId, cause.message)));
  return { threadId: input.threadId, requestedAt };
});

export const threadFocusHandlers = {
  thread_focus: threadFocus,
} satisfies Parameters<typeof ThreadFocusToolkit.toLayer>[0];

export const ThreadFocusToolkitHandlersLive = ThreadFocusToolkit.toLayer(threadFocusHandlers);
