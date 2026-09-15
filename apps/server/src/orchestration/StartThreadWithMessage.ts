/**
 * Create a thread and start its first turn, in one place.
 *
 * `thread.turn.start.bootstrap` is expanded by the WebSocket layer, so anything
 * that dispatches straight to the engine — the Command Center relay's
 * `thread_create`, the feads "Open as P3 thread" action — has to issue the two
 * commands itself. That pair is this module, so those callers share one
 * definition of "a new thread with a first message" instead of each writing
 * their own.
 *
 * @module StartThreadWithMessage
 */
import {
  CommandId,
  type MessageId,
  type ModelSelection,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";

import type { OrchestrationDispatchError } from "./Errors.ts";
import * as OrchestrationEngine from "./Services/OrchestrationEngine.ts";

export interface StartThreadWithMessageInput {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  /** The first user message. */
  readonly messageId: MessageId;
  readonly text: string;
  /** Thread the request is attributed to, when one asked for it. */
  readonly origin?: { readonly threadId: ThreadId };
  readonly createdAt: string;
  /** Names the source in both command ids, e.g. `command-center` or `feads`. */
  readonly commandSource: string;
}

export interface StartThreadWithMessageResult {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly sequence: number;
}

const commandId = (source: string, tag: string) =>
  CommandId.make(`server:${source}-${tag}:${NodeCrypto.randomUUID()}`);

/**
 * Dispatch `thread.create` then `thread.turn.start`. The id is expected to be
 * fresh, so there is no prior incarnation to drain; the reported sequence is
 * the turn's, which is what a caller waits on.
 */
export const startThreadWithMessage: (
  input: StartThreadWithMessageInput,
) => Effect.Effect<
  StartThreadWithMessageResult,
  OrchestrationDispatchError,
  OrchestrationEngine.OrchestrationEngineService
> = Effect.fn("StartThreadWithMessage.startThreadWithMessage")(function* (input) {
  const engine = yield* OrchestrationEngine.OrchestrationEngineService;
  const origin = input.origin === undefined ? {} : { origin: input.origin };
  yield* engine.dispatch({
    type: "thread.create",
    commandId: commandId(input.commandSource, "create-thread"),
    threadId: input.threadId,
    projectId: input.projectId,
    title: input.title,
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    branch: input.branch ?? null,
    worktreePath: input.worktreePath ?? null,
    ...origin,
    createdAt: input.createdAt,
  });
  const { sequence } = yield* engine.dispatch({
    type: "thread.turn.start",
    commandId: commandId(input.commandSource, "create-turn"),
    threadId: input.threadId,
    message: { messageId: input.messageId, role: "user", text: input.text, attachments: [] },
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    ...origin,
    createdAt: input.createdAt,
  });
  return { threadId: input.threadId, messageId: input.messageId, sequence };
});
