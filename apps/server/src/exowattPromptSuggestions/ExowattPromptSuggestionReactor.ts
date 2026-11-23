// exowatt: after each completed top-level run, ask a small model on the run's own provider for
// 3–4 next prompts and add them to the thread's prompt suggestion (the composer chips). Gated by
// `promptSuggestionsEnabled`; it never blocks a turn, skips stale runs, and failures only log.
import {
  isDelegatedAppThread,
  type OrchestrationV2Run,
  type ServerProviderModel,
  type ThreadId,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as NodeOS from "node:os";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

/** Threads generating at once. Each is one short call. */
const WORKERS = 2;
const GENERATION_TIMEOUT = "60 seconds";
/** Runs already handled, so a completed run's later updates never cost a second call. */
const HANDLED_RUNS = 512;

// Cheapest first. `mini` needs a separator so `gemini` does not count.
const CHEAP_MODEL_PATTERNS = [
  /haiku/i,
  /(?:^|[-/._])(?:luna|mini|flash|nano|lite)(?:[-._]|$)/i,
  /sonnet/i,
];

/**
 * The cheapest-looking model on the session model's own provider (`exowatt/opus` →
 * `exowatt/haiku`, `claude-opus-5-5` → `claude-haiku-5-5`), or null when there is none, so a
 * suggestion never runs on the session's expensive model.
 */
export function promptSuggestionModel(
  models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "supportsTextGeneration">>,
  sessionModel: string,
): string | null {
  const slash = sessionModel.indexOf("/");
  const prefix = slash > 0 ? sessionModel.slice(0, slash + 1) : "";
  const slugs = models
    .filter((model) => model.supportsTextGeneration !== false && model.slug.startsWith(prefix))
    .map((model) => model.slug);
  for (const pattern of CHEAP_MODEL_PATTERNS) {
    // The newest version sorts last: claude-haiku-5-5 after claude-haiku-4-5-20251001.
    const newest = slugs
      .filter((slug) => pattern.test(slug.slice(prefix.length)))
      .toSorted((left, right) => left.localeCompare(right, "en", { numeric: true }))
      .at(-1);
    if (newest !== undefined) return newest;
  }
  return null;
}

/** A completed run a person started, the only kind worth suggesting a reply to. */
export function isSuggestionRun(run: OrchestrationV2Run): boolean {
  return run.status === "completed" && run.delegatedTaskId === undefined;
}

export class ExowattPromptSuggestionReactor extends Context.Service<
  ExowattPromptSuggestionReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly consider: (run: OrchestrationV2Run) => Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/exowattPromptSuggestions/ExowattPromptSuggestionReactor") {}

export const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  const handled = new Set<string>();
  const queued = new Map<ThreadId, OrchestrationV2Run>();

  // The run a new message would follow; a cancelled run that never started does not count.
  const isLatestRun = (run: OrchestrationV2Run) =>
    projections
      .getThreadRecords(run.threadId, ["runs"], { runStatuses: [], includeLatestRun: true })
      .pipe(Effect.map((records) => records.runs.at(-1)?.id === run.id));

  const generate = Effect.fn("ExowattPromptSuggestionReactor.generate")(function* (
    run: OrchestrationV2Run,
  ) {
    const generatePromptSuggestions = textGeneration.generatePromptSuggestions;
    if (generatePromptSuggestions === undefined) return;
    if (!(yield* serverSettings.getSettings).promptSuggestionsEnabled) return;
    if (!(yield* isLatestRun(run))) return;
    const thread = yield* projections.getThread(run.threadId);
    if (thread.deletedAt !== null || isDelegatedAppThread(thread)) return;
    const [user] = (yield* projections.getThreadRecords(run.threadId, ["messages"], {
      messageIds: [run.userMessageId],
    })).messages;
    // Nobody types after automations, agent-sent messages or slash commands.
    const userMessage = user?.text.trim() ?? "";
    if (
      userMessage.length === 0 ||
      userMessage.startsWith("/") ||
      user?.scheduledTaskId !== undefined ||
      user?.senderThreadId !== undefined
    ) {
      return;
    }
    const assistantMessage = (yield* projections.getThreadRecords(run.threadId, ["messages"], {
      messageRunIds: [run.id],
      messageRoles: ["assistant"],
    })).messages.findLast((message) => message.text.trim().length > 0)?.text;
    if (assistantMessage === undefined) return;
    const instance = yield* registry.getInstance(run.providerInstanceId);
    if (instance === undefined) return;
    const model = promptSuggestionModel(
      (yield* instance.snapshot.getSnapshot).models,
      run.modelSelection.model,
    );
    if (model === null) return;
    const project = yield* projects
      .get(thread.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const generated = yield* generatePromptSuggestions({
      cwd:
        thread.worktreePath ??
        (Option.isSome(project) ? project.value.workspaceRoot : undefined) ??
        NodeOS.homedir(),
      projectTitle: Option.isSome(project) ? project.value.title : undefined,
      userMessage,
      assistantMessage,
      modelSelection: { instanceId: run.providerInstanceId, model },
    }).pipe(Effect.timeoutOption(GENERATION_TIMEOUT));
    if (Option.isNone(generated) || generated.value.suggestions.length === 0) return;
    // A newer turn may have started while this one was generating.
    if (!(yield* isLatestRun(run))) return;
    yield* sessions.offerPromptSuggestions({
      threadId: run.threadId,
      runId: run.id,
      suggestions: generated.value.suggestions,
    });
  });

  const process = Effect.fn("ExowattPromptSuggestionReactor.process")(function* (
    threadId: ThreadId,
  ) {
    const run = queued.get(threadId);
    if (run === undefined) return;
    queued.delete(threadId);
    yield* generate(run).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logDebug("Prompt suggestions failed", { threadId, cause }),
      ),
    );
  });

  const workers = yield* Effect.forEach(Array.from({ length: WORKERS }), () =>
    makeDrainableWorker(process),
  );
  let nextWorker = 0;

  const consider: ExowattPromptSuggestionReactor["Service"]["consider"] = Effect.fn(
    "ExowattPromptSuggestionReactor.consider",
  )(function* (run) {
    if (!isSuggestionRun(run) || handled.has(run.id)) return;
    handled.add(run.id);
    for (const runId of handled) {
      if (handled.size <= HANDLED_RUNS) break;
      handled.delete(runId);
    }
    // A thread's newest completed run replaces one still waiting for a worker.
    const alreadyQueued = queued.has(run.threadId);
    queued.set(run.threadId, run);
    if (alreadyQueued) return;
    const worker = workers[nextWorker % workers.length]!;
    nextWorker += 1;
    yield* worker.enqueue(run.threadId);
  });

  const start: ExowattPromptSuggestionReactor["Service"]["start"] = Effect.fn(
    "ExowattPromptSuggestionReactor.start",
  )(function* () {
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) =>
        event.type === "run.updated" ? consider(event.payload) : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Prompt suggestion reactor stopped", { cause }),
        ),
      ),
    );
  });

  const drain = Effect.forEach(workers, (worker) => worker.drain, { discard: true });

  return ExowattPromptSuggestionReactor.of({ start, consider, drain });
});

export const layer = Layer.effect(ExowattPromptSuggestionReactor, make);
