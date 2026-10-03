// @effect-diagnostics nodeBuiltinImport:off - this CLI is the filesystem/HTTP process boundary.
// @effect-diagnostics globalFetch:off - the installed CLI calls its colocated live server.
// @effect-diagnostics globalDate:off - command timestamps are created at this process boundary.
// @effect-diagnostics globalTimers:off - bounded polling waits for asynchronous provider startup.
// @effect-diagnostics preferSchemaOverJson:off - request/response bodies cross the HTTP boundary.
// @effect-diagnostics globalErrorInEffectCatch:off - CLI failures are normalized for terminal output.
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type ModelSelection,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag, GlobalFlag } from "effect/unstable/cli";
import * as NodeCrypto from "node:crypto";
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

type ShellThread = {
  readonly id: string;
  readonly session: null | {
    readonly status: "starting" | "ready" | "running" | "error" | "stopped";
    readonly lastError: string | null;
  };
};

type ShellSnapshot = {
  readonly projects: ReadonlyArray<ShellProject>;
  readonly threads: ReadonlyArray<ShellThread>;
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

function makeId<T extends string>(): T {
  return NodeCrypto.randomUUID() as T;
}

function projectMatches(project: ShellProject, identifier: string): boolean {
  if (project.id === identifier) return true;
  return NodePath.resolve(project.workspaceRoot) === NodePath.resolve(identifier);
}

async function requestJson(
  origin: string,
  token: string,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const response = await fetch(`${origin}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
      ...init?.headers,
    },
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text.length > 0 ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  if (!response.ok) {
    throw new ThreadCliError(
      `P3 server request ${path} failed (${response.status}): ${typeof body === "string" ? body : JSON.stringify(body)}`,
    );
  }
  return body;
}

type JsonRequest = typeof requestJson;

async function waitForThreadStart(
  origin: string,
  token: string,
  threadId: string,
  request: JsonRequest = requestJson,
): Promise<ShellThread["session"]> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const shell = (await request(origin, token, "/api/orchestration/shell")) as ShellSnapshot;
    const session = shell.threads.find((thread) => thread.id === threadId)?.session;
    if (session?.status === "error") {
      throw new ThreadCliError(session.lastError ?? "Provider session failed to start.");
    }
    if (session?.status === "ready" || session?.status === "running") return session;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new ThreadCliError(`Timed out waiting for thread '${threadId}' to start.`);
}

export async function dispatchThreadStart(input: {
  readonly origin: string;
  readonly token: string;
  readonly projectId: string;
  readonly title: string;
  readonly message: string;
  readonly worktreePath: string | null;
  readonly modelSelection: ModelSelection;
  readonly adoptedPhiSession: string | null;
  readonly createdAt: string;
  readonly request?: JsonRequest;
  readonly randomId?: () => string;
}) {
  const request = input.request ?? requestJson;
  const randomId = input.randomId ?? (() => makeId<string>());
  const threadId = ThreadId.make(randomId());
  const createCommand = {
    type: "thread.create" as const,
    commandId: CommandId.make(randomId()),
    threadId,
    projectId: ProjectId.make(input.projectId),
    title: input.title,
    modelSelection: input.modelSelection,
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    branch: null,
    worktreePath: input.worktreePath,
    createdAt: input.createdAt,
  };
  const createResult = await request(input.origin, input.token, "/api/orchestration/dispatch", {
    method: "POST",
    body: JSON.stringify(createCommand),
  });
  try {
    const turnResult = await request(input.origin, input.token, "/api/orchestration/dispatch", {
      method: "POST",
      body: JSON.stringify({
        type: "thread.turn.start",
        commandId: CommandId.make(randomId()),
        threadId,
        message: {
          messageId: MessageId.make(randomId()),
          role: "user",
          text: input.message,
          attachments: [],
        },
        modelSelection: input.modelSelection,
        ...(input.adoptedPhiSession
          ? {
              adoptProviderSession: {
                driver: "phi",
                sessionPath: input.adoptedPhiSession,
              },
            }
          : {}),
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        createdAt: input.createdAt,
      }),
    });
    const session = await waitForThreadStart(input.origin, input.token, threadId, request);
    return { threadId, createResult, turnResult, session };
  } catch (cause) {
    await request(input.origin, input.token, "/api/orchestration/dispatch", {
      method: "POST",
      body: JSON.stringify({
        type: "thread.delete",
        commandId: CommandId.make(randomId()),
        threadId,
      }),
    }).catch(() => undefined);
    throw cause;
  }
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
  adoptPhiSession: Flag.String("adopt-phi-session").pipe(
    Flag.withDescription("Exact existing Phi JSONL session path to adopt."),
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
        const commandCreatedAt = DateTime.formatIso(yield* DateTime.now);
        const output = yield* withTemporarySession(environmentAuth, (token) =>
          Effect.tryPromise({
            try: async () => {
              const shell = (await requestJson(
                runtime.value.origin,
                token,
                "/api/orchestration/shell",
              )) as ShellSnapshot;
              const identifier = flags.project.trim();
              const project = shell.projects.find((candidate) =>
                projectMatches(candidate, identifier),
              );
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
              const adoptionPath = Option.isSome(flags.adoptPhiSession)
                ? NodePath.resolve(flags.adoptPhiSession.value)
                : undefined;
              const cache = await loadProviderCache(
                config.providerStatusCacheDir,
                selection.instanceId,
              );
              if (adoptionPath !== undefined && cache.driver !== "phi") {
                throw new ThreadCliError("--adopt-phi-session requires a Phi provider instance.");
              }

              const worktreePath = worktree ? effectiveCwd : null;
              const adoptedPhiSession = adoptionPath ?? null;
              const dispatched = await dispatchThreadStart({
                origin: runtime.value.origin,
                token,
                projectId: project.id,
                title: Option.getOrUndefined(flags.title)?.trim() || "New thread",
                message: flags.message,
                worktreePath,
                modelSelection: selection,
                adoptedPhiSession,
                createdAt: commandCreatedAt,
              });
              return {
                ...dispatched,
                projectId: project.id,
                worktreePath,
                modelSelection: selection,
                adoptedPhiSession,
              };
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
