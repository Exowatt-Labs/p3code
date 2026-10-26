<<<<<<< HEAD
import {
  OrchestratorMcpFailure,
  OrchestratorMcpThreadListResult,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadSendResult,
  OrchestratorMcpThreadWaitResult,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  type OrchestratorMcpThreadListItem,
  type OrchestratorMcpThreadStatus,
  type OrchestratorMcpThreadTimelineItem,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { mcpToolSession, type McpToolSession } from "../mcp/AcpMcpStdioBridge.ts";
import { readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";

/**
 * Short enough that a run which stops to ask the user something is noticed
 * soon, since `t3_thread_wait` only returns on a terminal run.
 */
const WAIT_SLICE_MS = 15_000;
const READ_PAGE_LIMIT = 100;
const TITLE_MAX_CHARS = 80;

export class ThreadServerNotRunningError extends Schema.TaggedError<ThreadServerNotRunningError>()(
  "ThreadServerNotRunningError",
  { baseDir: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return `No running T3 Code server uses ${this.baseDir}. Start T3 Code, then retry.`;
  }
}

export class ThreadServerUnreachableError extends Schema.TaggedError<ThreadServerUnreachableError>()(
  "ThreadServerUnreachableError",
  { origin: Schema.String, cause: Schema.Defect() },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    const reason = this.cause instanceof Error ? ` ${this.cause.message}` : "";
    return `Could not reach the T3 Code server at ${this.origin}.${reason}`;
  }
}

export class ThreadToolFailedError extends Schema.TaggedError<ThreadToolFailedError>()(
  "ThreadToolFailedError",
  { tool: Schema.String, detail: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}

export class ThreadUsageError extends Schema.TaggedError<ThreadUsageError>()("ThreadUsageError", {
  detail: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}

export class ThreadProjectNotFoundError extends Schema.TaggedError<ThreadProjectNotFoundError>()(
  "ThreadProjectNotFoundError",
  { identifier: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return `No T3 Code project matches '${this.identifier}'. Pass a project id or a path inside a project.`;
  }
}

/** Exit code 2 lets a script tell "needs a human" apart from a failed run. */
export class ThreadNeedsInputError extends Schema.TaggedError<ThreadNeedsInputError>()(
  "ThreadNeedsInputError",
  { threadId: ThreadId },
) {
  override readonly [Runtime.errorReported] = false;
  override readonly [Runtime.errorExitCode] = 2;

  override get message(): string {
    return `Thread ${this.threadId} is waiting for an answer. Open it in T3 Code to respond.`;
  }
}

export class ThreadRunEndedError extends Schema.TaggedError<ThreadRunEndedError>()(
  "ThreadRunEndedError",
  { threadId: ThreadId, status: Schema.String, error: Schema.optional(Schema.String) },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    const reason = this.error === undefined ? "." : `: ${this.error}`;
    return `Thread ${this.threadId} stopped with status ${this.status}${reason}`;
  }
}

const ThreadCliError = Schema.Union([
  ThreadServerNotRunningError,
  ThreadServerUnreachableError,
  ThreadToolFailedError,
  ThreadUsageError,
  ThreadProjectNotFoundError,
  ThreadNeedsInputError,
  ThreadRunEndedError,
]);
const isThreadCliError = Schema.is(ThreadCliError);

/**
 * These errors are expected outcomes for a script, so they print as one line
 * on stderr instead of the runtime's logged stack trace.
 */
const reportThreadErrors = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) =>
      isThreadCliError(error) ? Console.error(error.message) : Effect.void,
    ),
  );

const decodeFailureText = Schema.decodeUnknownOption(Schema.fromJsonString(OrchestratorMcpFailure));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const printJson = (value: unknown) => Console.log(encodeJson(value));

const ToolResult = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(Schema.Unknown),
  content: Schema.optional(
    Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
  ),
});

const decodeToolResult = Schema.decodeUnknownEffect(ToolResult);

const ProjectListResult = Schema.Struct({
  projects: Schema.Array(
    Schema.Struct({ id: ProjectId, title: Schema.String, workspaceRoot: Schema.String }),
  ),
  nextCursor: Schema.NullOr(Schema.Int),
});

const ThreadLaunchResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  runId: Schema.NullOr(RunId),
});

const toolFailureDetail = (result: typeof ToolResult.Type) => {
  const text = result.content?.find((part) => part.text !== undefined)?.text ?? "";
  return Option.match(decodeFailureText(text), {
    onNone: () => text || "The tool call failed.",
    onSome: (failure) => failure.message,
  });
};

const makeThreadTools = (session: McpToolSession, origin: string) => {
  const unexpected = (tool: string) =>
    new ThreadToolFailedError({
      tool,
      detail: `The server sent an unexpected ${tool} result. Update the t3 CLI to match the server.`,
    });
  return {
    call: Effect.fn("cli.thread.callTool")(function* <S extends Schema.Decoder<unknown>>(
      tool: string,
      args: Readonly<Record<string, unknown>>,
      schema: S,
    ): Effect.fn.Return<S["Type"], ThreadServerUnreachableError | ThreadToolFailedError> {
      const raw = yield* session
        .call(tool, args)
        .pipe(Effect.mapError((cause) => new ThreadServerUnreachableError({ origin, cause })));
      const result = yield* decodeToolResult(raw).pipe(Effect.mapError(() => unexpected(tool)));
      if (result.isError === true) {
        return yield* new ThreadToolFailedError({ tool, detail: toolFailureDetail(result) });
      }
      return yield* Schema.decodeUnknownEffect(schema)(result.structuredContent).pipe(
        Effect.mapError(() => unexpected(tool)),
      );
    }),
  };
};
export type ThreadTools = ReturnType<typeof makeThreadTools>;

/**
 * Signs in as a short-lived MCP client of the running server, the same way an
 * outside agent does, and revokes that session when the command ends.
 */
const withThreadTools = Effect.fn("cli.thread.withThreadTools")(function* <A, E, R>(
  flags: { readonly baseDir: Option.Option<string> },
  run: (tools: ThreadTools) => Effect.Effect<A, E, R>,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel);
  return yield* Effect.gen(function* () {
    const runtimeState = yield* readPersistedServerRuntimeState(config.serverRuntimeStatePath);
    if (Option.isNone(runtimeState)) {
      return yield* new ThreadServerNotRunningError({ baseDir: config.baseDir });
    }
    const origin = runtimeState.value.origin;
    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const issued = yield* Effect.acquireRelease(
      environmentAuth.issueMcpClientSession({
        label: "t3 thread cli",
        // The CLI runs as the machine's owner. New threads still start at
        // the project's default mode, never at this ceiling by default.
        access: "full-access",
        client: { deviceType: "bot" },
      }),
      (session) =>
        environmentAuth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
    );
    const session = yield* mcpToolSession({
      endpoint: new URL("/mcp", origin).href,
      authorization: `Bearer ${issued.token}`,
      clientName: "t3-thread-cli",
    }).pipe(Effect.mapError((cause) => new ThreadServerUnreachableError({ origin, cause })));
    return yield* run(makeThreadTools(session, origin));
  }).pipe(
    Effect.scoped,
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
      ),
    ),
  );
});

const readMessageArgument = Effect.fn("cli.thread.readMessage")(function* (argument: string) {
  const text =
    argument === "-"
      ? yield* Stdio.Stdio.pipe(
          Effect.flatMap((stdio) => stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)),
        )
      : argument;
  if (text.trim().length === 0) {
    return yield* new ThreadUsageError({ detail: "The message is empty." });
  }
  return text;
});

const listAllProjects = Effect.fn("cli.thread.listAllProjects")(function* (tools: ThreadTools) {
  const projects: Array<(typeof ProjectListResult.Type)["projects"][number]> = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page: typeof ProjectListResult.Type = yield* tools.call(
      "t3_project_list",
      { cursor, limit: 100 },
      ProjectListResult,
    );
    projects.push(...page.projects);
    cursor = page.nextCursor;
  }
  return projects;
});

/** A project id, or a path inside a project's folder (deepest project wins). */
const resolveProject = Effect.fn("cli.thread.resolveProject")(function* (
  tools: ThreadTools,
  identifier: string,
) {
  const projects = yield* listAllProjects(tools);
  const byId = projects.find((project) => project.id === identifier);
  if (byId !== undefined) return byId;

  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  // Stored roots keep the path the project was added with, which may pass
  // through a symlink (macOS /tmp), so both sides compare as real paths.
  const realPath = (value: string) =>
    fileSystem.realPath(value).pipe(Effect.orElseSucceed(() => value));
  const target = yield* realPath(path.resolve(yield* HostProcess.WorkingDirectory, identifier));
  const roots = yield* Effect.forEach(projects, (project) =>
    Effect.map(realPath(project.workspaceRoot), (root) => ({ project, root })),
  );
  const containing = roots
    .filter(({ root }) => {
      const relative = path.relative(root, target);
      return (
        relative === "" ||
        (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
      );
    })
    .toSorted((left, right) => right.root.length - left.root.length)[0];
  if (containing === undefined) {
    return yield* new ThreadProjectNotFoundError({ identifier });
  }
  return containing.project;
});

/** Every item on a timeline view, oldest first. */
const readTimeline = Effect.fn("cli.thread.readTimeline")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  view: "messages" | "activity",
) {
  const items: Array<OrchestratorMcpThreadTimelineItem> = [];
  let afterPosition: number | undefined;
  let page: OrchestratorMcpThreadReadResult;
  do {
    page = yield* tools.call(
      "t3_thread_read",
      {
        threadId,
        view,
        limit: READ_PAGE_LIMIT,
        runLimit: 1,
        ...(afterPosition === undefined ? {} : { afterPosition }),
      },
      OrchestratorMcpThreadReadResult,
    );
    items.push(...page.items);
    afterPosition = page.nextPosition ?? undefined;
  } while (page.hasMore && afterPosition !== undefined);
  return { thread: page.thread, items };
});

/** Item text past the read's per-item cap. */
const readFullText = Effect.fn("cli.thread.readFullText")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  item: OrchestratorMcpThreadTimelineItem,
) {
  let text = item.text ?? "";
  let nextTextOffset = item.textTruncated ? (item.nextTextOffset ?? null) : null;
  while (nextTextOffset !== null) {
    const page = yield* tools.call(
      "t3_thread_read",
      { threadId, itemId: item.itemId, textOffset: nextTextOffset, runLimit: 1 },
      OrchestratorMcpThreadReadResult,
    );
    const chunk = page.items.find((candidate) => candidate.itemId === item.itemId);
    if (chunk === undefined) break;
    text += chunk.text ?? "";
    nextTextOffset = chunk.textTruncated ? (chunk.nextTextOffset ?? null) : null;
  }
  return text;
});

/** The run's last assistant message, or its last error when it did not complete. */
const runResultText = Effect.fn("cli.thread.runResultText")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  runId: RunId,
  type: "assistant_message" | "error",
) {
  const { items } = yield* readTimeline(
    tools,
    threadId,
    type === "assistant_message" ? "messages" : "activity",
  );
  const item = items.findLast((candidate) => candidate.runId === runId && candidate.type === type);
  return item === undefined ? null : yield* readFullText(tools, threadId, item);
});

type WaitOutcome =
  | {
      readonly type: "ended";
      readonly runId: RunId | null;
      readonly status: OrchestratorMcpThreadStatus;
    }
  | { readonly type: "needs_input" };

/**
 * Waits for this exact run, following a restart to its continuation, so a
 * message another client sends meanwhile cannot stand in for its result.
 */
export const waitForRun = Effect.fn("cli.thread.waitForRun")(function* (
  tools: ThreadTools,
  threadId: ThreadId,
  runId: RunId,
) {
  const waitSlice = (timeoutMs: number) =>
    tools.call("t3_thread_wait", { threadId, runId, timeoutMs }, OrchestratorMcpThreadWaitResult);
  const ended = (waited: OrchestratorMcpThreadWaitResult) =>
    ({ type: "ended", runId: waited.runId, status: waited.status }) satisfies WaitOutcome;
  while (true) {
    const waited = yield* waitSlice(WAIT_SLICE_MS);
    if (!waited.timedOut) return ended(waited);
    // A pending request on this run, or on an earlier run this one is queued
    // behind, blocks it until someone answers.
    const { thread } = yield* tools.call(
      "t3_thread_read",
      { threadId, limit: 1, runLimit: 1 },
      OrchestratorMcpThreadReadResult,
    );
    if (thread.pendingRequestCount > 0) {
      // The count is thread-wide: if this run ended since the slice, the
      // request belongs to a later run.
      const recheck = yield* waitSlice(1);
      return recheck.timedOut ? ({ type: "needs_input" } satisfies WaitOutcome) : ended(recheck);
    }
  }
});

/**
 * With --json the result always reaches stdout, so a script keeps the thread
 * id even when the run fails.
 */
const finishRun = Effect.fn("cli.thread.finishRun")(function* (
  tools: ThreadTools,
  input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly json: boolean;
  },
) {
  const outcome = yield* waitForRun(tools, input.threadId, input.runId);
  const runId = outcome.type === "ended" ? (outcome.runId ?? input.runId) : input.runId;
  const status = outcome.type === "ended" ? outcome.status : "waiting";
  const reply =
    status === "completed"
      ? yield* runResultText(tools, input.threadId, runId, "assistant_message")
      : null;
  const error =
    status === "completed" || status === "waiting"
      ? null
      : yield* runResultText(tools, input.threadId, runId, "error");
  if (input.json) {
    yield* printJson({ threadId: input.threadId, runId, status, reply, error });
  } else if (reply !== null) {
    yield* Console.log(reply);
  }
  if (outcome.type === "needs_input") {
    return yield* new ThreadNeedsInputError({ threadId: input.threadId });
  }
  if (status !== "completed") {
    return yield* new ThreadRunEndedError({
      threadId: input.threadId,
      status,
      ...(error === null ? {} : { error }),
    });
  }
});

const titleFromMessage = (message: string) => {
  const firstLine = message.trim().split("\n")[0]?.trim() ?? "";
  return firstLine.length > TITLE_MAX_CHARS
    ? `${firstLine.slice(0, TITLE_MAX_CHARS - 1).trimEnd()}…`
    : firstLine;
};

const launchWorkspaceStrategy = (input: {
  readonly worktree: Option.Option<string>;
  readonly branch: Option.Option<string>;
}) =>
  Option.match(input.worktree, {
    onNone: () =>
      Option.isSome(input.branch)
        ? Effect.fail(new ThreadUsageError({ detail: "--branch needs --worktree <base-ref>." }))
        : Effect.void,
    onSome: (baseRef) =>
      Effect.succeed({
        type: "worktree" as const,
        baseRef,
        ...Option.match(input.branch, { onNone: () => ({}), onSome: (branch) => ({ branch }) }),
      }),
  });

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print JSON instead of text."),
  Flag.withDefault(false),
);
const waitFlag = Flag.Boolean("wait").pipe(
  Flag.withDescription(
    "Wait for the agent to finish and print its reply. Exits 1 if the run fails and 2 if it waits for an answer.",
  ),
  Flag.withDefault(false),
);
const messageArgument = Argument.String("message").pipe(
  Argument.withDescription("Message for the agent, or - to read it from stdin."),
);
const threadArgument = Argument.String("thread").pipe(Argument.withDescription("Thread id."));

const decodeThreadIdValue = Schema.decodeUnknownEffect(ThreadId);
const decodeTitle = Schema.decodeUnknownEffect(TrimmedNonEmptyString);
const decodeThreadId = (value: string) =>
  decodeThreadIdValue(value.trim()).pipe(
    Effect.mapError(() => new ThreadUsageError({ detail: `'${value}' is not a thread id.` })),
  );

const threadListCommand = Command.make("list", {
  ...projectLocationFlags,
  project: Flag.String("project").pipe(
    Flag.withDescription("Project id or a path inside the project. Defaults to this directory."),
    Flag.withDefault("."),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("List a project's threads, newest first."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.thread.list")(function* (tools) {
        const project = yield* resolveProject(tools, flags.project);
        const threads: Array<OrchestratorMcpThreadListItem> = [];
        let cursor: number | null = 0;
        while (cursor !== null) {
          const page: OrchestratorMcpThreadListResult = yield* tools.call(
            "t3_thread_list",
            { projectId: project.id, includeSubagents: false, limit: 100, cursor },
            OrchestratorMcpThreadListResult,
          );
          threads.push(...page.threads);
          cursor = page.nextCursor;
        }
        if (flags.json) {
          return yield* printJson(threads);
        }
        for (const thread of threads) {
          yield* Console.log(`${thread.threadId}  ${thread.status.padEnd(11)}  ${thread.title}`);
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const threadStartCommand = Command.make("start", {
  ...projectLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project id or a path inside the project, such as ."),
  ),
  message: messageArgument,
  title: Flag.String("title").pipe(
    Flag.withDescription("Thread title. Defaults to the message's first line."),
    Flag.optional,
  ),
  provider: Flag.String("provider").pipe(
    Flag.withDescription("Provider instance id. Pass with --model."),
    Flag.optional,
  ),
  model: Flag.String("model").pipe(
    Flag.withDescription("Model slug. Defaults to the project's default model."),
    Flag.optional,
  ),
  worktree: Flag.String("worktree").pipe(
    Flag.withDescription(
      "Run in a new git worktree based on this branch, tag, or commit, instead of the project folder.",
    ),
    Flag.optional,
  ),
  branch: Flag.String("branch").pipe(
    Flag.withDescription("Branch name for the new worktree."),
    Flag.optional,
  ),
  wait: waitFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Start a thread in a project and print its id."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const message = yield* readMessageArgument(flags.message);
      const workspaceStrategy = yield* launchWorkspaceStrategy(flags);
      if (Option.isSome(flags.provider) !== Option.isSome(flags.model)) {
        return yield* new ThreadUsageError({ detail: "--provider and --model go together." });
      }
      const title = yield* decodeTitle(
        Option.getOrElse(flags.title, () => titleFromMessage(message)),
      ).pipe(Effect.mapError(() => new ThreadUsageError({ detail: "The title is empty." })));
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.start")(function* (tools) {
          const project = yield* resolveProject(tools, flags.project);
          const launched = yield* tools.call(
            "t3_thread_launch",
            {
              projectId: project.id,
              title,
              message,
              ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
              ...(Option.isSome(flags.provider) && Option.isSome(flags.model)
                ? {
                    modelSelection: {
                      instanceId: flags.provider.value,
                      model: flags.model.value,
                    },
                  }
                : {}),
            },
            ThreadLaunchResult,
          );
          if (flags.wait && launched.runId !== null) {
            if (!flags.json) yield* Console.error(`Thread ${launched.threadId}`);
            return yield* finishRun(tools, {
              threadId: launched.threadId,
              runId: launched.runId,
              json: flags.json,
            });
          }
          yield* flags.json ? printJson(launched) : Console.log(launched.threadId);
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const threadSendCommand = Command.make("send", {
  ...projectLocationFlags,
  thread: threadArgument,
  message: messageArgument,
  wait: waitFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Send a message to a thread. A busy thread gets it as its next turn; nothing is interrupted.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      const message = yield* readMessageArgument(flags.message);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.send")(function* (tools) {
          const sent = yield* tools.call(
            "t3_thread_send",
            { threadId, message, mode: "queue" },
            OrchestratorMcpThreadSendResult,
          );
          if (flags.wait) {
            return yield* finishRun(tools, { threadId, runId: sent.runId, json: flags.json });
          }
          yield* flags.json
            ? printJson(sent)
            : Console.log(sent.delivery === "queued" ? "Queued." : "Sent.");
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const threadShowCommand = Command.make("show", {
  ...projectLocationFlags,
  thread: threadArgument,
  messages: Flag.Int("messages").pipe(
    Flag.withDescription("How many of the latest messages to print."),
    Flag.withDefault(10),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show a thread's state and its latest messages."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.thread.show")(function* (tools) {
          const { thread, items } = yield* readTimeline(tools, threadId, "messages");
          const conversation = items.filter(
            (item) => item.type === "user_message" || item.type === "assistant_message",
          );
          const latest = conversation.slice(Math.max(0, conversation.length - flags.messages));
          const messages = yield* Effect.forEach(latest, (item) =>
            readFullText(tools, threadId, item).pipe(
              Effect.map((text) => ({
                role: item.type === "user_message" ? "user" : "assistant",
                runId: item.runId,
                text,
              })),
            ),
          );
          if (flags.json) {
            return yield* printJson({ thread, messages });
          }
          yield* Console.log(thread.title);
          yield* Console.log(
            [thread.threadId, thread.status, `${thread.providerInstanceId}/${thread.model}`].join(
              "  ",
            ),
          );
          if (thread.worktreePath !== null) {
            yield* Console.log(`${thread.branch ?? "(no branch)"}  ${thread.worktreePath}`);
          }
          if (thread.pendingRequestCount > 0) {
            yield* Console.log(`Waiting for ${thread.pendingRequestCount} answer(s).`);
          }
          for (const entry of messages) {
            yield* Console.log(`\n[${entry.role}]\n${entry.text}`);
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

export const threadCommand = Command.make("thread").pipe(
  Command.withDescription("Start, message, and read threads on the running server."),
  Command.withSubcommands([
    threadListCommand,
    threadStartCommand,
    threadSendCommand,
    threadShowCommand,
  ]),
||||||| b72740852f
=======
// @effect-diagnostics nodeBuiltinImport:off - this CLI is the filesystem/HTTP process boundary.
// @effect-diagnostics globalFetch:off - the installed CLI calls its colocated live server.
// @effect-diagnostics globalDate:off - the start wait is a wall-clock deadline at this process boundary.
// @effect-diagnostics globalTimers:off - bounded polling waits for asynchronous provider startup.
// @effect-diagnostics preferSchemaOverJson:off - request/response bodies cross the HTTP boundary.
// @effect-diagnostics globalErrorInEffectCatch:off - CLI failures are normalized for terminal output.
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type ModelSelection,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { authLocationFlags, resolveCliAuthConfig } from "./config.ts";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

type ThinkingLevel = (typeof THINKING_LEVELS)[number];

type ShellProject = {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection: ModelSelection | null;
};

type ProviderCache = {
  readonly instanceId?: string;
  readonly driver?: string;
  readonly enabled?: boolean;
  readonly installed?: boolean;
  readonly models?: ReadonlyArray<{
    readonly slug?: string;
    readonly capabilities?: {
      readonly optionDescriptors?: ReadonlyArray<{
        readonly id?: string;
        readonly options?: ReadonlyArray<{ readonly id?: string }>;
      }>;
    };
  }>;
};

class ThreadCliError extends Error {
  override readonly name = "ThreadCliError";
}

const isProviderInstanceId = Schema.is(ProviderInstanceId);

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Emit JSON instead of human-readable output."),
  Flag.withDefault(false),
);

function projectMatches(project: ShellProject, identifier: string): boolean {
  if (project.id === identifier) return true;
  return NodePath.resolve(project.workspaceRoot) === NodePath.resolve(identifier);
}

/** One P3 MCP tool call: resolves to the tool's structured result, rejects on a tool error. */
export type McpToolCall = (name: string, args: Record<string, unknown>) => Promise<unknown>;

const MCP_PROTOCOL_VERSION = "2025-06-18";

/** Read the JSON-RPC message out of a plain JSON or a single-event SSE response body. */
function parseJsonRpcBody(contentType: string | null, text: string): unknown {
  if (contentType?.startsWith("text/event-stream") === true) {
    const data = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trim())
      .findLast((line) => line.length > 0);
    return data === undefined ? undefined : JSON.parse(data);
  }
  return text.length > 0 ? JSON.parse(text) : undefined;
}

/**
 * A minimal MCP client for the server's own `/mcp` endpoint, authenticated
 * with an environment session. `t3 thread start` goes through the same P3
 * `thread_create` tool outside agents use; v2 has no HTTP dispatch route.
 */
export async function openMcpToolCaller(
  origin: string,
  token: string,
): Promise<{ readonly call: McpToolCall; readonly close: () => Promise<void> }> {
  let sessionId: string | null = null;
  let nextId = 1;
  const post = async (body: Record<string, unknown>) => {
    const response = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...(sessionId === null
          ? {}
          : { "mcp-session-id": sessionId, "mcp-protocol-version": MCP_PROTOCOL_VERSION }),
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new ThreadCliError(`P3 MCP request failed (${response.status}): ${text}`);
    }
    sessionId = response.headers.get("mcp-session-id") ?? sessionId;
    return parseJsonRpcBody(response.headers.get("content-type"), text) as
      | { readonly result?: unknown; readonly error?: { readonly message?: string } }
      | undefined;
  };
  const initialized = await post({
    jsonrpc: "2.0",
    id: nextId++,
    method: "initialize",
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "t3-thread-cli", version: "1.0.0" },
    },
  });
  if (initialized?.error !== undefined) {
    throw new ThreadCliError(`P3 MCP initialize failed: ${initialized.error.message ?? "error"}`);
  }
  await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  return {
    call: async (name, args) => {
      const reply = await post({
        jsonrpc: "2.0",
        id: nextId++,
        method: "tools/call",
        params: { name, arguments: args },
      });
      if (reply?.error !== undefined) {
        throw new ThreadCliError(`${name} failed: ${reply.error.message ?? "error"}`);
      }
      const result = reply?.result as
        | {
            readonly isError?: boolean;
            readonly structuredContent?: unknown;
            readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
          }
        | undefined;
      const text = result?.content?.find((part) => part.type === "text")?.text;
      if (result?.isError === true) {
        throw new ThreadCliError(`${name} failed: ${text ?? "tool error"}`);
      }
      return result?.structuredContent ?? (text === undefined ? undefined : JSON.parse(text));
    },
    close: async () => {
      if (sessionId === null) return;
      await fetch(`${origin}/mcp`, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token}`,
          "mcp-session-id": sessionId,
          "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        },
      }).catch(() => undefined);
    },
  };
}

type ThreadStatus = {
  readonly state: string;
  readonly lastError: string | null;
  readonly latestRun: null | { readonly runId: string; readonly startedAt: string | null };
};

/** Wait until the first run has started (or settled); a failure is reported with its error. */
async function waitForThreadStart(
  call: McpToolCall,
  threadId: string,
  pollMs = 250,
): Promise<ThreadStatus> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const status = (await call("thread_status", { threadId })) as ThreadStatus;
    if (status.state === "failed") {
      throw new ThreadCliError(status.lastError ?? "The thread's first run failed to start.");
    }
    if (
      status.latestRun?.startedAt != null ||
      status.state === "finished" ||
      status.state === "needs-you"
    ) {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new ThreadCliError(`Timed out waiting for thread '${threadId}' to start.`);
}

/**
 * Launch a thread with its first message through P3's `thread_create` tool,
 * then wait for that run to start. The launch is one v2 command, so a failure
 * leaves no half-made thread behind.
 */
export async function dispatchThreadStart(input: {
  readonly call: McpToolCall;
  readonly projectId: string;
  readonly title: string | undefined;
  readonly message: string;
  readonly worktreePath: string | null;
  readonly modelSelection: ModelSelection;
  readonly pollMs?: number;
}) {
  const created = (await input.call("thread_create", {
    projectId: input.projectId,
    text: input.message,
    modelSelection: input.modelSelection,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.worktreePath === null ? {} : { worktreePath: input.worktreePath }),
  })) as { readonly threadId: string; readonly title: string; readonly runId: string | null };
  const status = await waitForThreadStart(input.call, created.threadId, input.pollMs);
  return { threadId: created.threadId, title: created.title, runId: created.runId, status };
}

function withTemporarySession<A, E, R>(
  environmentAuth: EnvironmentAuth.EnvironmentAuth["Service"],
  use: (token: string) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    environmentAuth.issueSession({
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      label: "t3 thread cli",
      subject: "headless-thread-launch",
    }),
    (issued) => use(issued.token),
    (issued) => environmentAuth.revokeSession(issued.sessionId).pipe(Effect.ignore({ log: true })),
  );
}

async function loadProviderCache(cacheDir: string, instanceId: string): Promise<ProviderCache> {
  if (!isProviderInstanceId(instanceId)) {
    throw new ThreadCliError(`Invalid provider instance id '${instanceId}'.`);
  }
  const cachePath = NodePath.join(cacheDir, `${instanceId}.json`);
  const text = await NodeFSP.readFile(cachePath, "utf8").catch((cause) => {
    throw new ThreadCliError(
      `Provider instance '${instanceId}' is unavailable or has no model cache: ${String(cause)}`,
    );
  });
  const parsed = JSON.parse(text) as ProviderCache;
  if (parsed.instanceId !== instanceId || parsed.enabled === false || parsed.installed === false) {
    throw new ThreadCliError(`Provider instance '${instanceId}' is not ready.`);
  }
  return parsed;
}

function withThinkingLevel(
  selection: ModelSelection,
  thinkingLevel: ThinkingLevel | undefined,
): ModelSelection {
  if (thinkingLevel === undefined) return selection;
  const options = (selection.options ?? []).filter((option) => option.id !== "thinkingLevel");
  return {
    ...selection,
    options: [...options, { id: "thinkingLevel", value: thinkingLevel }],
  };
}

export async function resolveThreadCliModelSelection(input: {
  readonly cacheDir: string;
  readonly project: ShellProject;
  readonly instanceId?: string;
  readonly model?: string;
  readonly thinkingLevel?: ThinkingLevel;
}): Promise<ModelSelection> {
  const projectDefault = input.project.defaultModelSelection;
  const instanceId = input.instanceId ?? projectDefault?.instanceId;
  const model = input.model ?? projectDefault?.model;
  if (!instanceId || !model) {
    throw new ThreadCliError(
      "The project has no default model selection; pass both --instance and --model.",
    );
  }
  const cache = await loadProviderCache(input.cacheDir, instanceId);
  const descriptor = cache.models?.find((candidate) => candidate.slug === model);
  if (!descriptor) {
    throw new ThreadCliError(
      `Model '${model}' is not available on provider instance '${instanceId}'.`,
    );
  }
  if (input.thinkingLevel !== undefined) {
    const supported = descriptor.capabilities?.optionDescriptors
      ?.find((candidate) => candidate.id === "thinkingLevel")
      ?.options?.flatMap((candidate) => (candidate.id ? [candidate.id] : []));
    const phiDefault = cache.driver === "phi" && model === "default";
    if (!phiDefault && !supported?.includes(input.thinkingLevel)) {
      throw new ThreadCliError(
        `Model '${model}' does not support thinking level '${input.thinkingLevel}'.`,
      );
    }
  }
  return withThinkingLevel(
    {
      instanceId: ProviderInstanceId.make(instanceId),
      model,
      ...(projectDefault?.instanceId === instanceId && projectDefault.model === model
        ? { options: projectDefault.options }
        : {}),
    },
    input.thinkingLevel,
  );
}

const threadStartCommand = Command.make("start", {
  ...authLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project id or workspace root containing the new thread."),
  ),
  message: Argument.String("message").pipe(Argument.withDescription("Initial user message.")),
  title: Flag.String("title").pipe(Flag.withDescription("Thread title."), Flag.optional),
  worktree: Flag.String("worktree").pipe(
    Flag.withDescription("Existing worktree path; defaults to the project's main checkout."),
    Flag.optional,
  ),
  instance: Flag.String("instance").pipe(
    Flag.withDescription("Provider instance id; defaults to the project selection."),
    Flag.optional,
  ),
  model: Flag.String("model").pipe(
    Flag.withDescription("Model slug; defaults to the project selection."),
    Flag.optional,
  ),
  thinkingLevel: Flag.Literals("thinking-level", THINKING_LEVELS).pipe(
    Flag.withDescription("Phi reasoning effort."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Create a P3 thread and start its first turn."),
  Command.withHandler((flags) => {
    const run = Effect.gen(function* () {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      const minimumLogLevel = config.logLevel;
      return yield* Effect.gen(function* () {
        const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const runtime = yield* readPersistedServerRuntimeState(config.serverRuntimeStatePath);
        if (Option.isNone(runtime)) {
          return yield* Effect.fail(new ThreadCliError("No running P3 server was discovered."));
        }
        const output = yield* withTemporarySession(environmentAuth, (token) =>
          Effect.tryPromise({
            try: async () => {
              const mcp = await openMcpToolCaller(runtime.value.origin, token);
              try {
                const listed = (await mcp.call("project_list", {})) as {
                  readonly projects: ReadonlyArray<{
                    readonly projectId: string;
                    readonly title: string;
                    readonly workspaceRoot: string;
                    readonly defaultModelSelection: ModelSelection | null;
                  }>;
                };
                const identifier = flags.project.trim();
                const project = listed.projects
                  .map((candidate) => ({ ...candidate, id: candidate.projectId }))
                  .find((candidate) => projectMatches(candidate, identifier));
                if (!project)
                  throw new ThreadCliError(`No active project found for '${identifier}'.`);

                const worktree = Option.getOrUndefined(flags.worktree);
                const effectiveCwd = worktree
                  ? await NodeFSP.realpath(NodePath.resolve(worktree))
                  : await NodeFSP.realpath(project.workspaceRoot);
                const selection = await resolveThreadCliModelSelection({
                  cacheDir: config.providerStatusCacheDir,
                  project,
                  ...(Option.isSome(flags.instance) ? { instanceId: flags.instance.value } : {}),
                  ...(Option.isSome(flags.model) ? { model: flags.model.value } : {}),
                  ...(Option.isSome(flags.thinkingLevel)
                    ? { thinkingLevel: flags.thinkingLevel.value }
                    : {}),
                });
                const worktreePath = worktree ? effectiveCwd : null;
                const title = Option.getOrUndefined(flags.title)?.trim();
                const dispatched = await dispatchThreadStart({
                  call: mcp.call,
                  projectId: project.id,
                  title: title === undefined || title.length === 0 ? undefined : title,
                  message: flags.message,
                  worktreePath,
                  modelSelection: selection,
                });
                return {
                  ...dispatched,
                  projectId: project.id,
                  worktreePath,
                  modelSelection: selection,
                };
              } finally {
                await mcp.close();
              }
            },
            catch: (cause) => (cause instanceof Error ? cause : new ThreadCliError(String(cause))),
          }),
        );
        yield* Console.log(
          flags.json
            ? JSON.stringify(output)
            : `Started thread ${output.threadId} in project ${output.projectId}.`,
        );
      }).pipe(
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(
            Layer.provide(ServerConfig.layer(config)),
            Layer.provide(Layer.succeed(References.MinimumLogLevel, minimumLogLevel)),
          ),
        ),
      );
    });
    return run;
  }),
);

export const threadCommand = Command.make("thread").pipe(
  Command.withDescription("Manage threads."),
  Command.withSubcommands([threadStartCommand]),
>>>>>>> origin/exowatt/main
);
