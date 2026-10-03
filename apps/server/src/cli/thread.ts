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
import { Argument, Command, Flag, GlobalFlag } from "effect/unstable/cli";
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
          EnvironmentAuth.runtimeLayer.pipe(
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
);
