import { MessageId } from "@t3tools/contracts";
import {
  ApprovalRequestId,
  EventId,
  type ModelSelection,
  type PhiSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeEvent,
  type ProviderSession,
  ProviderItemId,
  RuntimeItemId,
  RuntimeRequestId,
  RuntimeTaskId,
  ThreadId,
  type ThreadTokenUsageSnapshot,
  TurnId,
  EXOWATT_THREADS_MCP_CAPABILITY,
} from "@t3tools/contracts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { extractArtifactRefs } from "@t3tools/shared/threadArtifacts";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/unstable/process";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import * as ExowattHarnessConfig from "../../exowattHarnessConfig.ts";
import * as McpProviderSession from "../../mcp/McpProviderSession.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../Errors.ts";
import { runtimeStatusEntries } from "../exowattMcpServerStatus.ts";
import * as HarnessLaunchEnvironment from "../HarnessLaunchEnvironment.ts";
import { type P3FeadsCredential, phiFeadsEnvironment } from "../phi/PhiFeadsEnvironment.ts";
import { buildPhiRpcLaunch, resolvePhiLaunchArgs } from "../phi/PhiLaunch.ts";
import { materializePhiP3Extension } from "../phi/PhiP3Extension.ts";
import { P3_PHI_THREAD_TOOLS_ENV } from "../phi/PhiP3ExtensionSource.ts";
import {
  makePhiRpcConnection,
  parsePhiModelSlug,
  type PhiRpcConnection,
  type PhiRpcRecord,
  type PhiRpcSpawnOptions,
  PhiRpcError,
  phiRecordField,
  phiRecordNumber,
  phiRecordString,
} from "../phi/PhiRpc.ts";
import {
  phiDefaultThinkingLevel,
  phiSupportedThinkingLevels,
  type PhiThinkingLevel,
} from "../phi/PhiThinkingLevels.ts";
import { phiSupportedServiceTiers } from "../phi/PhiServiceTiers.ts";
import {
  isTerminalPhiSubagentStatus,
  PHI_SUBAGENT_LOST_MESSAGE,
  PHI_SUBAGENT_RESULTS_MESSAGE,
  PHI_SUBAGENT_STALL_MESSAGE,
  PHI_SUBAGENT_TOOL,
  phiLostSubagentRuns,
  phiSubagentCompletionStatus,
  phiSubagentFromRun,
  phiSubagentFromSuperviewAgent,
  phiSubagentRunsFromToolResult,
  phiSubagentSummary,
  phiSubagentTaskStatus,
  phiSubagentTypedUsage,
  type PhiLostSubagentRun,
  type PhiSubagentSnapshot,
} from "../phi/PhiSubagents.ts";
import {
  makePhiSuperviewListener,
  type PhiSuperviewError,
  type PhiSuperviewListener,
  type PhiSuperviewListenerOptions,
} from "../phi/PhiSuperview.ts";
import {
  type PhiWorkspaceStateRecord,
  phiWorkspaceStateFromEntryAppended,
} from "../phi/PhiWorkspaceState.ts";
import type { PhiAdapterShape } from "../Services/PhiAdapter.ts";

const PROVIDER = ProviderDriverKind.make("phi");
const PHI_RESUME_VERSION = 1 as const;
const FILE_CHANGE_TOOLS = new Set(["edit", "write", "apply_patch"]);
const BROWSER_TOOLS = new Set([
  "preview_inspect",
  "browser_open_path",
  "browser_logs",
  "browser_network_requests",
  "browser_screenshot",
]);
const WEB_TOOLS = new Set([
  "web_search",
  "web_fetch",
  "webfetch",
  "websearch",
  "fetch",
  "fetch_url",
]);

interface PhiActiveTurn {
  readonly turnId: TurnId;
  interrupted: boolean;
  assistantItemId: RuntimeItemId | undefined;
  assistantMessageIndex: number;
  assistantText: string;
  errorMessage: string | undefined;
  /**
   * Full error text of the most recent assistant message that ended with
   * `stopReason: "error"` (gateway 400s, rate limits, exhausted fallbacks).
   * A later successful assistant message clears it; if the turn settles while
   * it is still set, the turn failed on that error.
   */
  lastModelError: string | undefined;
  /** `requested->served` model pairs already announced this turn. */
  servedModelNotices: Set<string>;
}

function activeAssistantItemId(active: PhiActiveTurn): RuntimeItemId {
  if (!active.assistantItemId) {
    active.assistantItemId = RuntimeItemId.make(
      `phi-assistant:${active.turnId}:${active.assistantMessageIndex++}`,
    );
  }
  return active.assistantItemId;
}

interface PhiPendingUi {
  readonly phiRequestId: string;
  readonly method: "confirm" | "select" | "input" | "editor";
}

/**
 * One Phi subagent run as P3 has announced it. Phi describes the same run from
 * three sources (tool result roster, superview socket, results message); the
 * track remembers what has already been emitted so each lifecycle edge fires
 * once regardless of which source reports it first.
 */
interface PhiSubagentTrack {
  readonly taskId: RuntimeTaskId;
  toolCallId: string | undefined;
  name: string;
  task: string | undefined;
  model: string | undefined;
  agentName: string | undefined;
  /** Exowatt: the P3 thread this run listens to. */
  monitorTargetThreadId: string | undefined;
  started: boolean;
  completed: boolean;
  /**
   * The completion already carried Phi's `finalText`. Superview `subagent_end`
   * beats the `subagent-results` follow-up every time (the socket write happens
   * before Phi queues the message), so the first completion is usually bare
   * and the results message must be allowed to enrich it exactly once.
   */
  resultDelivered: boolean;
  lastProgressKey: string | undefined;
}

interface PhiSessionContext {
  readonly pendingInputDeliveries: Array<{ messageId: MessageId; text: string }>;
  readonly threadId: ThreadId;
  readonly scope: Scope.Closeable;
  readonly rpc: PhiRpcConnection;
  readonly superview: PhiSuperviewListener | undefined;
  session: ProviderSession;
  nativeDefaultModel: { readonly provider: string; readonly modelId: string } | undefined;
  currentModel: string;
  /** Last thinking level P3 asserted (or Phi announced) for this session. */
  currentThinkingLevel: string | undefined;
  currentServiceTier: string | undefined;
  readonly modelServiceTiers: Map<string, ReturnType<typeof phiSupportedServiceTiers>>;
  /**
   * Phi changed the model (or the level it runs at) behind P3's back in a way
   * a slug comparison cannot see, so the next selection must be re-asserted
   * even when P3 already believes Phi is on the requested model. Set by the
   * `error_fallback` family only: those reroutes are host-managed and clamp
   * the thinking level, while a refusal escalation is sticky by design.
   */
  modelAssertionStale: boolean;
  /**
   * Slug -> thinking levels the model supports, read once per session from
   * Phi's model list. Present (possibly empty) once the lookup has been tried,
   * so a Phi that cannot answer is not asked again every turn.
   */
  modelThinkingLevels: Map<string, ReadonlyArray<PhiThinkingLevel>> | undefined;
  /**
   * Exowatt: `contextWindow` of the model Phi is on (from `get_state` at start
   * and every `set_model` answer), so the composer meter has a ceiling.
   */
  contextWindowTokens: number | undefined;
  /** Exowatt: running token totals across the session's assistant messages. */
  readonly usageTotals: PhiUsageTotals;
  activeTurn: PhiActiveTurn | undefined;
  drainingInterruptedTurn: boolean;
  readonly pendingUi: Map<ApprovalRequestId, PhiPendingUi>;
  /** Latest `workspace-state` record of the active turn, applied at settle. */
  workspaceState: PhiWorkspaceStateRecord | undefined;
  readonly subagents: Map<string, PhiSubagentTrack>;
  readonly turns: Array<{ id: TurnId; items: Array<unknown> }>;
  eventFiber: Fiber.Fiber<void, never> | undefined;
  stopped: boolean;
}

export interface PhiAdapterOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly instanceId?: ProviderInstanceId;
  readonly runtimeExtensionPath?: string;
  readonly makeConnection?: (
    options: PhiRpcSpawnOptions,
  ) => Effect.Effect<
    PhiRpcConnection,
    PhiRpcError,
    ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
  >;
  readonly makeSuperviewListener?: (
    options: PhiSuperviewListenerOptions,
  ) => Effect.Effect<
    PhiSuperviewListener,
    PhiSuperviewError,
    Scope.Scope | FileSystem.FileSystem | Path.Path
  >;
  /**
   * Exowatt: whether the installed Phi honours `set_model` with
   * `persist: false` (MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION). Defaults to yes;
   * the driver answers from the provider probe's version.
   */
  readonly supportsLiveModelSync?: Effect.Effect<boolean>;
  /**
   * Exowatt: the feads credential forwarded to Phi so its Agentwatch presence
   * publisher can report P3 sessions. The Phi driver passes what
   * `FeadsService` resolved (Settings or `P3_FEADS_TOKEN`).
   */
  readonly feadsCredential?: Effect.Effect<P3FeadsCredential | undefined>;
}

const SUBAGENT_DESCRIPTION_MAX_CHARS = 1_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRecord(value: unknown, key: string): Record<string, unknown> | undefined {
  const field = phiRecordField(value, key);
  return isRecord(field) ? field : undefined;
}

// Phi extensions render status/widget text for a terminal; strip CSI/OSC
// sequences so the thread's work log shows plain text.
function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}

function messageText(message: unknown): string {
  const content = isRecord(message) ? message.content : undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [],
    )
    .join("");
}

function toolItemType(toolName: string) {
  if (FILE_CHANGE_TOOLS.has(toolName)) return "file_change" as const;
  if (BROWSER_TOOLS.has(toolName)) return "mcp_tool_call" as const;
  if (WEB_TOOLS.has(toolName)) return "web_search" as const;
  if (toolName === "bash") return "command_execution" as const;
  if (toolName === "read") return "dynamic_tool_call" as const;
  return "dynamic_tool_call" as const;
}

function toolTitle(toolName: string, args: unknown): string {
  if (isRecord(args)) {
    const command = typeof args.command === "string" ? args.command.trim() : "";
    const path = typeof args.path === "string" ? args.path.trim() : "";
    if (command) return command;
    if (path) return `${toolName} ${path}`;
  }
  return toolName;
}

function parseResumeCursor(value: unknown): { readonly sessionPath: string } | undefined {
  if (!isRecord(value) || value.schemaVersion !== PHI_RESUME_VERSION) return undefined;
  return typeof value.sessionPath === "string" && value.sessionPath.trim()
    ? { sessionPath: value.sessionPath.trim() }
    : undefined;
}

function modelFromState(
  value: unknown,
): { provider: string; modelId: string; contextWindow: number | undefined } | undefined {
  const model = readRecord(value, "model");
  const provider = model ? phiRecordString(model, "provider") : undefined;
  const modelId = model ? phiRecordString(model, "id") : undefined;
  return provider && modelId
    ? { provider, modelId, contextWindow: phiContextWindow(model) }
    : undefined;
}

/** `contextWindow` of a Phi Model object, when it is a usable positive integer. */
function phiContextWindow(model: unknown): number | undefined {
  const value = phiRecordNumber(model, "contextWindow");
  return value !== undefined && value > 0 ? Math.floor(value) : undefined;
}

interface PhiUsageTotals {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  total: number;
}

function nonNegativeCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * Exowatt: one assistant message's `usage` ({input, output, cacheRead,
 * cacheWrite, totalTokens}) folded into the session totals and shaped as the
 * context-window snapshot the composer meter reads. `input` is the uncached
 * part of the prompt; the prompt size is input + cacheRead + cacheWrite, and
 * what the next request will carry is that plus the output. Returns undefined
 * when the message reports no tokens at all (errors, empty retries).
 */
export function phiTokenUsageSnapshot(input: {
  readonly usage: unknown;
  readonly totals: PhiUsageTotals;
  readonly contextWindow: number | undefined;
  readonly requestedModel: string | undefined;
  readonly servedModel: string | undefined;
}): ThreadTokenUsageSnapshot | undefined {
  const usage = input.usage;
  if (!isRecord(usage)) return undefined;
  const lastInput = nonNegativeCount(usage.input);
  const lastCacheRead = nonNegativeCount(usage.cacheRead);
  const lastCacheWrite = nonNegativeCount(usage.cacheWrite);
  const lastOutput = nonNegativeCount(usage.output);
  const reported = nonNegativeCount(usage.totalTokens);
  const lastTotal =
    reported > 0 ? reported : lastInput + lastCacheRead + lastCacheWrite + lastOutput;
  if (lastTotal <= 0) return undefined;

  const totals = input.totals;
  totals.input += lastInput;
  totals.cacheRead += lastCacheRead;
  totals.cacheWrite += lastCacheWrite;
  totals.output += lastOutput;
  totals.total += lastTotal;

  const maxTokens = input.contextWindow;
  const usedTokens = maxTokens !== undefined ? Math.min(lastTotal, maxTokens) : lastTotal;
  return {
    usedTokens,
    lastUsedTokens: usedTokens,
    ...(totals.total > usedTokens ? { totalProcessedTokens: totals.total } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    inputTokens: totals.input,
    cachedInputTokens: totals.cacheRead,
    cacheWriteTokens: totals.cacheWrite,
    outputTokens: totals.output,
    lastInputTokens: lastInput,
    lastCachedInputTokens: lastCacheRead,
    lastCacheWriteTokens: lastCacheWrite,
    lastOutputTokens: lastOutput,
    ...(input.requestedModel ? { requestedModel: input.requestedModel } : {}),
    ...(input.servedModel ? { servedModel: input.servedModel } : {}),
  };
}

function normalizeModelId(value: string): string {
  const trimmed = value.trim().toLowerCase();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

/**
 * The gateway echoes the model it actually served (`responseModel`). Aliases
 * and dated ids of the same family count as a match (`fable` vs
 * `claude-fable-5-1`); a different family (`fable` vs `opus`) is a downgrade.
 */
function phiModelsMatch(requested: string, served: string): boolean {
  const a = normalizeModelId(requested);
  const b = normalizeModelId(served);
  return a === b || a.includes(b) || b.includes(a);
}

function stateResumeCursor(value: unknown): { schemaVersion: 1; sessionPath: string } | undefined {
  const sessionPath = phiRecordString(value, "sessionFile");
  return sessionPath ? { schemaVersion: PHI_RESUME_VERSION, sessionPath } : undefined;
}

export function makePhiAdapter(settings: PhiSettings, options: PhiAdapterOptions = {}) {
  return Effect.gen(function* () {
    const boundInstanceId = options.instanceId ?? ProviderInstanceId.make("phi");
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const crypto = yield* Crypto.Crypto;
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const serverConfig = yield* ServerConfig;
    const harnessEnvironment = yield* HarnessLaunchEnvironment.forChild();
    // Exowatt: the same service, kept for the per-session `phi mcp status` probe.
    const harnessLaunchEnvironment = yield* HarnessLaunchEnvironment.HarnessLaunchEnvironment;
    const runtimeEvents = yield* PubSub.unbounded<ProviderRuntimeEvent>();
    const sessions = new Map<ThreadId, PhiSessionContext>();
    const environment = options.environment ?? harnessEnvironment;
    const connectionFactory = options.makeConnection ?? makePhiRpcConnection;
    // The driver supplies this from `FeadsService`; an adapter built without
    // it still launches Phi, just with whatever credential the captured
    // environment already carried.
    const feadsCredential: Effect.Effect<P3FeadsCredential | undefined> =
      options.feadsCredential ?? Effect.succeed(undefined);
    const resolvedLaunchArgs = resolvePhiLaunchArgs(settings.launchArgs);

    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const uuid = crypto.randomUUIDv4.pipe(Effect.orDie);
    const runtimeExtensionPath =
      options.runtimeExtensionPath ?? (yield* materializePhiP3Extension());
    const superviewFactory = options.makeSuperviewListener ?? makePhiSuperviewListener;
    // Phi spools superview events here whenever the socket is unreachable, so
    // P3-launched sessions never grow the user's global ~/.pi superview feed.
    const superviewSpoolPath = path.join(
      serverConfig.providerStatusCacheDir,
      "phi-runtime",
      "superview-spool.jsonl",
    );
    const eventBase = (ctx: PhiSessionContext, turnId?: TurnId) =>
      Effect.all({
        eventId: Effect.map(uuid, EventId.make),
        createdAt: nowIso,
      }).pipe(
        Effect.map((stamp) => ({
          ...stamp,
          provider: PROVIDER,
          providerInstanceId: boundInstanceId,
          threadId: ctx.threadId,
          ...(turnId ? { turnId } : {}),
        })),
      );
    const emit = (event: ProviderRuntimeEvent) =>
      PubSub.publish(runtimeEvents, event).pipe(Effect.asVoid);

    const requireSession = (threadId: ThreadId) => {
      const ctx = sessions.get(threadId);
      return ctx && !ctx.stopped
        ? Effect.succeed(ctx)
        : Effect.fail(new ProviderAdapterSessionNotFoundError({ provider: PROVIDER, threadId }));
    };

    /**
     * Record the model Phi is really running (a fallback it chose itself, a
     * restore, or a selection P3 just applied). `currentModel` is what makes
     * `applyModelSelection` decide anything, and `session.model` is what the
     * thread displays, so both have to follow Phi or the thread lies about
     * which model answered.
     */
    const adoptPhiModel = (ctx: PhiSessionContext, slug: string) =>
      Effect.gen(function* () {
        if (!slug || ctx.currentModel === slug) return;
        ctx.currentModel = slug;
        ctx.session = { ...ctx.session, model: slug, updatedAt: yield* nowIso };
      });

    const stopContext = (ctx: PhiSessionContext) =>
      Effect.gen(function* () {
        if (ctx.stopped) return;
        ctx.stopped = true;
        sessions.delete(ctx.threadId);
        for (const [requestId, pending] of ctx.pendingUi) {
          ctx.pendingUi.delete(requestId);
          yield* ctx.rpc
            .send({
              type: "extension_ui_response",
              id: pending.phiRequestId,
              cancelled: true,
            })
            .pipe(Effect.ignore);
        }
        yield* ctx.rpc.terminate;
        yield* Scope.close(ctx.scope, Exit.void).pipe(Effect.ignore);
      });

    const failSession = (
      ctx: PhiSessionContext,
      message: string,
      errorClass: "provider_error" | "transport_error" = "transport_error",
    ) =>
      Effect.gen(function* () {
        if (ctx.stopped) return;
        const active = ctx.activeTurn;
        if (active) {
          active.errorMessage = message;
          yield* emit({
            ...(yield* eventBase(ctx, active.turnId)),
            type: "turn.completed",
            payload: { state: "failed", errorMessage: message },
          });
          ctx.activeTurn = undefined;
        }
        yield* emit({
          ...(yield* eventBase(ctx)),
          type: "runtime.error",
          payload: { message, class: errorClass },
        });
        yield* emit({
          ...(yield* eventBase(ctx)),
          type: "session.exited",
          payload: { reason: message, recoverable: false, exitKind: "error" },
        });
        yield* stopContext(ctx);
      });

    const protocolDesync = (ctx: PhiSessionContext, detail: string) =>
      failSession(ctx, `Phi RPC protocol desynchronized: ${detail}`, "transport_error");

    const requireActiveTurn = (
      ctx: PhiSessionContext,
      eventType: string,
    ): Effect.Effect<PhiActiveTurn | undefined, never> =>
      ctx.activeTurn
        ? Effect.succeed(ctx.activeTurn)
        : ctx.drainingInterruptedTurn
          ? Effect.succeed(undefined as PhiActiveTurn | undefined)
          : protocolDesync(ctx, `${eventType} arrived without an active P3 turn`).pipe(
              Effect.as(undefined),
            );

    // Supersession (workspace-state contract): a record stops applying the
    // moment a new turn starts in the session, however that turn began. A
    // record stashed by a turn that never settled (interrupted) is dropped too.
    const supersedeWorkspaceState = (ctx: PhiSessionContext) =>
      Effect.sync(() => {
        ctx.workspaceState = undefined;
      });

    // Persist every settled turn's workspace-state as a timeline activity.
    // `awaiting-human` is a passive hand-back rather than a blocking question:
    // the projection keeps the thread in needs-you while the composer remains
    // a normal next-turn composer.
    const surfaceWorkspaceState = (ctx: PhiSessionContext, turnId?: TurnId) =>
      Effect.gen(function* () {
        const record = ctx.workspaceState;
        ctx.workspaceState = undefined;
        if (!record) return;
        const recordedAt = yield* nowIso;
        yield* emit({
          ...(yield* eventBase(ctx, turnId)),
          type: "workspace-state.recorded",
          payload: {
            endState: record.endState,
            ...(record.question ? { question: record.question } : {}),
            openItems: record.openItems,
            ...(record.feadsEpic ? { feadsEpic: record.feadsEpic } : {}),
            recordedAt,
          },
        });
      });

    // Phi starts runs on its own when background subagents deliver their
    // results (`subagent-results` is a follow-up with triggerTurn). Those runs
    // have no P3 prompt behind them, so open a synthetic turn the same way the
    // Claude adapter does for background agent responses between prompts.
    const beginSyntheticTurn = (ctx: PhiSessionContext) =>
      Effect.gen(function* () {
        yield* supersedeWorkspaceState(ctx);
        const turnId = TurnId.make(yield* uuid);
        ctx.activeTurn = {
          turnId,
          interrupted: false,
          assistantItemId: undefined,
          assistantMessageIndex: 0,
          assistantText: "",
          errorMessage: undefined,
          lastModelError: undefined,
          servedModelNotices: new Set(),
        };
        ctx.session = {
          ...ctx.session,
          status: "running",
          activeTurnId: turnId,
          updatedAt: yield* nowIso,
        };
        yield* emit({
          ...(yield* eventBase(ctx, turnId)),
          type: "turn.started",
          payload: ctx.session.model ? { model: ctx.session.model } : {},
        });
      });

    const subagentLinkage = (track: PhiSubagentTrack) => ({
      taskType: "subagent",
      title: track.name,
      role: track.agentName ?? "subagent",
      ...(track.model ? { model: track.model } : {}),
      ...(track.toolCallId ? { toolUseId: track.toolCallId } : {}),
      ...(track.monitorTargetThreadId
        ? { monitorTarget: { threadId: ThreadId.make(track.monitorTargetThreadId) } }
        : {}),
    });

    const subagentDescription = (track: PhiSubagentTrack) => {
      const text = track.task ?? track.name;
      return text.length > SUBAGENT_DESCRIPTION_MAX_CHARS
        ? `${text.slice(0, SUBAGENT_DESCRIPTION_MAX_CHARS - 1)}…`
        : text;
    };

    const syncSubagent = (
      ctx: PhiSessionContext,
      snapshot: PhiSubagentSnapshot,
      toolCallId?: string,
      resultOrigin?: typeof PHI_SUBAGENT_RESULTS_MESSAGE,
    ): Effect.Effect<void, never> =>
      Effect.gen(function* () {
        let track = ctx.subagents.get(snapshot.runId);
        if (!track) {
          track = {
            taskId: RuntimeTaskId.make(snapshot.runId),
            toolCallId: undefined,
            name: snapshot.name,
            task: undefined,
            model: undefined,
            agentName: undefined,
            monitorTargetThreadId: undefined,
            started: false,
            completed: false,
            resultDelivered: false,
            lastProgressKey: undefined,
          };
          ctx.subagents.set(snapshot.runId, track);
        }
        if (toolCallId && !track.toolCallId) track.toolCallId = toolCallId;
        if (snapshot.name !== snapshot.runId) track.name = snapshot.name;
        if (snapshot.task) track.task = snapshot.task;
        if (snapshot.model) track.model = snapshot.model;
        if (snapshot.agentName) track.agentName = snapshot.agentName;
        if (snapshot.monitorTargetThreadId) {
          track.monitorTargetThreadId = snapshot.monitorTargetThreadId;
        }

        const turnId = ctx.activeTurn?.turnId;
        const description = subagentDescription(track);
        if (!track.started) {
          track.started = true;
          yield* emit({
            ...(yield* eventBase(ctx, turnId)),
            type: "task.started",
            payload: { taskId: track.taskId, description, ...subagentLinkage(track) },
          });
        }
        const typedUsage = phiSubagentTypedUsage(
          snapshot.usage,
          snapshot.startedAt,
          snapshot.endedAt,
        );
        if (track.completed) {
          // Only the results message knows the final text, tool count and
          // cost; superview reported the end without them. Re-emit the
          // completion once so the client can fill the result in (its fold
          // keeps the frozen status and enriches fill-if-missing). Without
          // this the row keeps the last live activity ("thinking") forever.
          if (
            track.resultDelivered ||
            !isTerminalPhiSubagentStatus(snapshot.status) ||
            !snapshot.finalText
          ) {
            return;
          }
          track.resultDelivered = true;
          const summary = phiSubagentSummary(snapshot);
          yield* emit({
            ...(yield* eventBase(ctx, turnId)),
            type: "task.completed",
            payload: {
              taskId: track.taskId,
              status: phiSubagentCompletionStatus(snapshot.status),
              ...(summary ? { summary } : {}),
              ...(resultOrigin ? { resultOrigin } : {}),
              ...(typedUsage ? { typedUsage } : {}),
              ...subagentLinkage(track),
            },
          });
          return;
        }

        if (isTerminalPhiSubagentStatus(snapshot.status)) {
          track.completed = true;
          track.resultDelivered = snapshot.finalText !== undefined;
          const summary = phiSubagentSummary(snapshot);
          if (snapshot.status !== "done") {
            yield* emit({
              ...(yield* eventBase(ctx, turnId)),
              type: "task.updated",
              payload: {
                taskId: track.taskId,
                status: phiSubagentTaskStatus(snapshot.status),
                ...(snapshot.errorMessage ? { error: snapshot.errorMessage } : {}),
                ...(snapshot.endedAt !== undefined
                  ? { endedAt: DateTime.formatIso(DateTime.makeUnsafe(snapshot.endedAt)) }
                  : {}),
                ...subagentLinkage(track),
              },
            });
          }
          yield* emit({
            ...(yield* eventBase(ctx, turnId)),
            type: "task.completed",
            payload: {
              taskId: track.taskId,
              status: phiSubagentCompletionStatus(snapshot.status),
              ...(summary ? { summary } : {}),
              ...(resultOrigin ? { resultOrigin } : {}),
              ...(typedUsage ? { typedUsage } : {}),
              ...subagentLinkage(track),
            },
          });
          return;
        }

        const status = phiSubagentTaskStatus(snapshot.status);
        const progressKey = [
          status ?? "",
          snapshot.activity ?? "",
          snapshot.lastToolName ?? "",
          String(typedUsage?.totalTokens ?? ""),
        ].join("\u0000");
        if (progressKey === track.lastProgressKey) return;
        track.lastProgressKey = progressKey;
        yield* emit({
          ...(yield* eventBase(ctx, turnId)),
          type: "task.progress",
          payload: {
            taskId: track.taskId,
            description,
            ...(snapshot.activity ? { summary: snapshot.activity } : {}),
            ...(snapshot.lastToolName ? { lastToolName: snapshot.lastToolName } : {}),
            ...(typedUsage ? { typedUsage } : {}),
            ...(status ? { status } : {}),
            ...subagentLinkage(track),
          },
        });
      });

    const syncSubagentRuns = (
      ctx: PhiSessionContext,
      runs: ReadonlyArray<PhiSubagentSnapshot>,
      toolCallId?: string,
      resultOrigin?: typeof PHI_SUBAGENT_RESULTS_MESSAGE,
    ) =>
      Effect.forEach(runs, (run) => syncSubagent(ctx, run, toolCallId, resultOrigin), {
        discard: true,
      });

    const loseSubagents = (ctx: PhiSessionContext, runs: ReadonlyArray<PhiLostSubagentRun>) =>
      Effect.forEach(
        runs,
        ({ runId, name }) =>
          Effect.gen(function* () {
            let track = ctx.subagents.get(runId);
            if (track?.completed) return;
            if (!track) {
              // Phi announces lost runs on session start, i.e. after P3 (or
              // Phi) restarted and this adapter never saw them launch. The
              // client still holds them as running from the previous
              // process, so close them by run id anyway: the run id is the
              // task id P3 announced for that launch.
              track = {
                taskId: RuntimeTaskId.make(runId),
                toolCallId: undefined,
                name,
                task: undefined,
                model: undefined,
                agentName: undefined,
                monitorTargetThreadId: undefined,
                started: true,
                completed: false,
                resultDelivered: false,
                lastProgressKey: undefined,
              };
              ctx.subagents.set(runId, track);
            }
            track.completed = true;
            track.resultDelivered = true;
            const error = "Phi restarted before this subagent delivered its results.";
            const turnId = ctx.activeTurn?.turnId;
            yield* emit({
              ...(yield* eventBase(ctx, turnId)),
              type: "task.updated",
              payload: {
                taskId: track.taskId,
                status: "interrupted",
                error,
                ...subagentLinkage(track),
              },
            });
            yield* emit({
              ...(yield* eventBase(ctx, turnId)),
              type: "task.completed",
              payload: {
                taskId: track.taskId,
                status: "stopped",
                summary: error,
                ...subagentLinkage(track),
              },
            });
          }),
        { discard: true },
      );

    const handleCustomMessage = (
      ctx: PhiSessionContext,
      message: Record<string, unknown>,
    ): Effect.Effect<void, never> =>
      Effect.gen(function* () {
        const customType = phiRecordString(message, "customType");
        const details = phiRecordField(message, "details");
        switch (customType) {
          case PHI_SUBAGENT_RESULTS_MESSAGE: {
            const runs = phiRecordField(details, "runs");
            if (!Array.isArray(runs)) return;
            yield* syncSubagentRuns(
              ctx,
              runs.flatMap((run) => {
                const snapshot = phiSubagentFromRun(run);
                return snapshot ? [snapshot] : [];
              }),
              undefined,
              PHI_SUBAGENT_RESULTS_MESSAGE,
            );
            return;
          }
          case PHI_SUBAGENT_LOST_MESSAGE:
            yield* loseSubagents(ctx, phiLostSubagentRuns(details));
            return;
          case PHI_SUBAGENT_STALL_MESSAGE: {
            const name = phiRecordString(details, "name");
            const note = stripAnsi(messageText(message)).trim();
            const track = name
              ? [...ctx.subagents.values()].find(
                  (candidate) => candidate.name === name && !candidate.completed,
                )
              : undefined;
            if (!track || !note) return;
            yield* emit({
              ...(yield* eventBase(ctx, ctx.activeTurn?.turnId)),
              type: "task.progress",
              payload: {
                taskId: track.taskId,
                description: subagentDescription(track),
                summary: note,
                ...subagentLinkage(track),
              },
            });
            return;
          }
          default:
            return;
        }
      });

    const processSuperviewRecord = (ctx: PhiSessionContext, record: PhiRpcRecord) =>
      Effect.gen(function* () {
        const event = phiRecordString(record, "event");
        if (event !== "subagent_update" && event !== "subagent_end") return;
        const snapshot = phiSubagentFromSuperviewAgent(phiRecordField(record, "agent"));
        if (!snapshot) return;
        yield* syncSubagent(ctx, snapshot);
      });

    const handleExtensionUiRequest = (
      ctx: PhiSessionContext,
      record: PhiRpcRecord,
    ): Effect.Effect<void, never> =>
      Effect.gen(function* () {
        const phiRequestId = phiRecordString(record, "id");
        const method = phiRecordString(record, "method");
        if (!phiRequestId || !method) {
          yield* protocolDesync(ctx, "malformed extension_ui_request");
          return;
        }
        const turnId = ctx.activeTurn?.turnId;
        // Status, widget, title and editor requests are transient Phi UI chrome.
        // Persisting them as runtime warnings turns animated status text (for
        // example the subagent elapsed-time ticker) into thousands of chat rows.
        // `notify` is the only non-blocking request that represents a durable
        // user-facing message.
        if (["setStatus", "setWidget", "setTitle", "set_editor_text"].includes(method)) return;
        if (method === "notify") {
          const rawMessage = phiRecordString(record, "message");
          const message = rawMessage ? stripAnsi(rawMessage).trim() : undefined;
          if (message) {
            yield* emit({
              ...(yield* eventBase(ctx, turnId)),
              type: "runtime.warning",
              payload: { message },
            });
          }
          return;
        }
        if (!["confirm", "select", "input", "editor"].includes(method)) {
          yield* protocolDesync(ctx, `unsupported blocking extension UI method '${method}'`);
          return;
        }
        const requestId = ApprovalRequestId.make(yield* uuid);
        ctx.pendingUi.set(requestId, {
          phiRequestId,
          method: method as PhiPendingUi["method"],
        });
        if (method === "confirm") {
          yield* emit({
            ...(yield* eventBase(ctx, turnId)),
            type: "request.opened",
            requestId: RuntimeRequestId.make(requestId),
            providerRefs: { providerRequestId: phiRequestId },
            payload: {
              requestType: "command_execution_approval",
              detail:
                [phiRecordString(record, "title"), phiRecordString(record, "message")]
                  .filter(Boolean)
                  .join("\n") || "Phi requests approval.",
              options: [
                { decision: "accept", label: "Allow once" },
                { decision: "decline", label: "Decline" },
              ],
            },
          });
          return;
        }
        const optionsValue = phiRecordField(record, "options");
        const options = Array.isArray(optionsValue)
          ? optionsValue.filter((entry): entry is string => typeof entry === "string")
          : [];
        yield* emit({
          ...(yield* eventBase(ctx, turnId)),
          type: "user-input.requested",
          requestId: RuntimeRequestId.make(requestId),
          providerRefs: { providerRequestId: phiRequestId },
          payload: {
            questions: [
              {
                id: "value",
                header: method === "select" ? "Select" : method === "editor" ? "Edit" : "Input",
                question: phiRecordString(record, "title") ?? "Phi requests input.",
                options: options.map((label) => ({
                  label,
                  description: label,
                })),
                multiSelect: false,
              },
            ],
          },
        });
      });

    const handleToolEvent = (
      ctx: PhiSessionContext,
      record: PhiRpcRecord,
      phase: "start" | "update" | "end",
    ): Effect.Effect<void, never> =>
      Effect.gen(function* () {
        const active = yield* requireActiveTurn(ctx, `tool_execution_${phase}`);
        if (!active) return;
        const toolCallId = phiRecordString(record, "toolCallId");
        const toolName = phiRecordString(record, "toolName");
        if (!toolCallId || !toolName) {
          yield* protocolDesync(ctx, `malformed tool_execution_${phase}`);
          return;
        }
        const itemId = RuntimeItemId.make(`phi-tool:${toolCallId}`);
        const args = phiRecordField(record, "args");
        const result =
          phase === "update"
            ? phiRecordField(record, "partialResult")
            : phiRecordField(record, "result");
        const itemType = toolItemType(toolName);
        const refs = extractArtifactRefs({
          itemType,
          data: { toolName, args },
          toolCallId,
          harness: "phi",
        });
        const payload = {
          itemType,
          status:
            phase === "end"
              ? record["isError"] === true
                ? ("failed" as const)
                : ("completed" as const)
              : ("inProgress" as const),
          title: toolTitle(toolName, args),
          data: { toolName, args, ...(result === undefined ? {} : { result }) },
          ...(refs.length > 0 ? { refs } : {}),
        };
        yield* emit({
          ...(yield* eventBase(ctx, active.turnId)),
          type:
            phase === "start"
              ? "item.started"
              : phase === "update"
                ? "item.updated"
                : "item.completed",
          itemId,
          providerRefs: { providerItemId: ProviderItemId.make(toolCallId) },
          payload,
        } as ProviderRuntimeEvent);
        // The subagent tool's result/update carries the run roster (background
        // launches return it immediately with status pending/running).
        if (toolName === PHI_SUBAGENT_TOOL && phase !== "start") {
          yield* syncSubagentRuns(ctx, phiSubagentRunsFromToolResult(result), toolCallId);
        }
      });

    const failUnconfirmedInputs = (ctx: PhiSessionContext, error: string) =>
      Effect.gen(function* () {
        for (const pending of ctx.pendingInputDeliveries.splice(0)) {
          yield* emit({
            ...(yield* eventBase(ctx)),
            type: "input.failed",
            payload: { messageId: pending.messageId, error },
          });
        }
      });

    const settleActiveTurn = (ctx: PhiSessionContext) =>
      Effect.gen(function* () {
        const active = ctx.activeTurn;
        if (!active) {
          if (ctx.drainingInterruptedTurn) {
            ctx.drainingInterruptedTurn = false;
            return;
          }
          yield* protocolDesync(ctx, "agent_settled arrived without an active P3 turn");
          return;
        }
        const state = yield* ctx.rpc.request({ type: "get_state" }, 5_000).pipe(Effect.result);
        if (Result.isFailure(state)) {
          yield* failSession(ctx, state.failure.message);
          return;
        }
        if (phiRecordField(state.success, "isStreaming") !== false) {
          yield* protocolDesync(ctx, "agent_settled reported a non-idle state");
          return;
        }
        yield* failUnconfirmedInputs(
          ctx,
          "Phi finished without confirming this message entered its context. Check the conversation before retrying.",
        );
        ctx.activeTurn = undefined;
        const updatedAt = yield* nowIso;
        const { activeTurnId: _activeTurnId, ...session } = ctx.session;
        ctx.session = { ...session, status: "ready", updatedAt };
        ctx.turns.push({
          id: active.turnId,
          items: [{ role: "assistant", content: active.assistantText }],
        });
        yield* emit({
          ...(yield* eventBase(ctx, active.turnId)),
          type: "turn.completed",
          payload:
            active.errorMessage || active.lastModelError
              ? {
                  state: "failed",
                  errorMessage: (active.errorMessage ?? active.lastModelError) as string,
                }
              : { state: "completed", stopReason: "stop" },
        });
        yield* surfaceWorkspaceState(ctx, active.turnId);
      });

    const processRecord = (ctx: PhiSessionContext, record: PhiRpcRecord) =>
      Effect.gen(function* () {
        const type = phiRecordString(record, "type");
        switch (type) {
          case "agent_start": {
            if (!ctx.activeTurn && !ctx.drainingInterruptedTurn) {
              yield* beginSyntheticTurn(ctx);
            }
            return;
          }
          case "turn_start": {
            yield* requireActiveTurn(ctx, type);
            return;
          }
          case "agent_settled": {
            yield* settleActiveTurn(ctx);
            return;
          }
          case "message_start": {
            const userMessage = readRecord(record, "message");
            if (userMessage?.role === "user") {
              // Match actual context insertion, never queue removal (abort also empties queues).
              // FIFO disambiguates repeated identical messages without acknowledging extension input.
              const pending = ctx.pendingInputDeliveries[0];
              if (pending && messageText(userMessage).trim() === pending.text) {
                ctx.pendingInputDeliveries.shift();
                yield* emit({
                  ...(yield* eventBase(ctx, ctx.activeTurn?.turnId)),
                  type: "input.consumed",
                  payload: { messageId: pending.messageId },
                });
              }
              return;
            }
            // Extension messages (subagent results, lost/stall notes) are not
            // turn-scoped: Phi can inject them at session start or between runs.
            if (readRecord(record, "message")?.role === "custom") return;
            const active = yield* requireActiveTurn(ctx, type);
            if (!active || readRecord(record, "message")?.role !== "assistant") return;
            if (!active.assistantItemId) {
              const itemId = activeAssistantItemId(active);
              yield* emit({
                ...(yield* eventBase(ctx, active.turnId)),
                type: "item.started",
                itemId,
                payload: { itemType: "assistant_message", status: "inProgress" },
              });
            }
            return;
          }
          case "message_update": {
            const active = yield* requireActiveTurn(ctx, type);
            if (!active) return;
            const delta = readRecord(record, "assistantMessageEvent");
            const deltaType = delta ? phiRecordString(delta, "type") : undefined;
            const text = delta ? phiRecordString(delta, "delta") : undefined;
            if (!text || (deltaType !== "text_delta" && deltaType !== "thinking_delta")) return;
            if (deltaType === "text_delta") active.assistantText += text;
            yield* emit({
              ...(yield* eventBase(ctx, active.turnId)),
              type: "content.delta",
              itemId: activeAssistantItemId(active),
              payload: {
                streamKind: deltaType === "text_delta" ? "assistant_text" : "reasoning_text",
                delta: text,
                ...(delta && typeof delta.contentIndex === "number"
                  ? { contentIndex: delta.contentIndex }
                  : {}),
              },
            });
            return;
          }
          case "message_end": {
            const message = readRecord(record, "message");
            if (message?.role === "custom") {
              yield* handleCustomMessage(ctx, message);
              return;
            }
            const active = yield* requireActiveTurn(ctx, type);
            if (!active || message?.role !== "assistant") return;
            const finalText = messageText(message);
            if (finalText && !active.assistantText) active.assistantText = finalText;
            const itemId = activeAssistantItemId(active);
            const requestedModel = phiRecordString(message, "model");
            const requestedProvider = phiRecordString(message, "provider");
            const requestedRef = requestedModel
              ? `${requestedProvider ? `${requestedProvider}/` : ""}${requestedModel}`
              : undefined;
            // The gateway's `responseModel` is the only proof of what actually
            // answered. It rides failed messages too (older Phi builds omit it
            // there), and an error attributed to the wrong model is exactly the
            // confusion this notice exists to prevent.
            const servedModel = phiRecordString(message, "responseModel");
            const served =
              requestedModel && servedModel && !phiModelsMatch(requestedModel, servedModel)
                ? servedModel
                : undefined;
            const failed = phiRecordString(message, "stopReason") === "error";
            if (failed) {
              // Phi records the gateway's full error body on the message and
              // keeps going (auto-retry, ponytail). Without this the error
              // was an empty assistant bubble and the turn reported success.
              const errorText =
                phiRecordString(message, "errorMessage")?.trim() || "Phi model request failed.";
              // Newer Phi builds already prefix the body with the attribution
              // (`exowatt/terra (gateway served claude-fable-5): ...`, phi #44).
              // Prefixing again would print both models twice in one line.
              const attribution =
                !requestedRef || errorText.includes(requestedRef)
                  ? ""
                  : served
                    ? ` (requested ${requestedRef}, served ${served})`
                    : ` (${requestedRef})`;
              const fullMessage = `Phi model request failed${attribution}: ${errorText}`;
              active.lastModelError = fullMessage;
              yield* emit({
                ...(yield* eventBase(ctx, active.turnId)),
                type: "runtime.error",
                payload: { message: fullMessage, class: "provider_error" },
              });
            } else {
              active.lastModelError = undefined;
            }
            // Only on the success branch: a failed message already names both
            // models in its error, and a second row saying the same thing is
            // noise. "Served by", not "downgraded" - a gateway alias mapping
            // onto its upstream is normal, not a demotion.
            if (served && requestedModel && !failed) {
              const noticeKey = `${requestedModel}->${served}`;
              if (!active.servedModelNotices.has(noticeKey)) {
                active.servedModelNotices.add(noticeKey);
                yield* emit({
                  ...(yield* eventBase(ctx, active.turnId)),
                  type: "runtime.warning",
                  payload: {
                    message: `Model served by ${served}: requested ${requestedRef}`,
                    detail: { requested: requestedRef, served },
                  },
                });
              }
            }
            // Exowatt: every assistant message carries the request's token
            // usage; surface it so the composer shows context size, the
            // prompt-cache hit rate and the model that actually answered.
            const tokenUsage = failed
              ? undefined
              : phiTokenUsageSnapshot({
                  usage: message.usage,
                  totals: ctx.usageTotals,
                  contextWindow: ctx.contextWindowTokens,
                  requestedModel: requestedRef,
                  servedModel,
                });
            if (tokenUsage) {
              yield* emit({
                ...(yield* eventBase(ctx, active.turnId)),
                type: "thread.token-usage.updated",
                payload: { usage: tokenUsage },
              });
            }
            yield* emit({
              ...(yield* eventBase(ctx, active.turnId)),
              type: "item.completed",
              itemId,
              payload: {
                itemType: "assistant_message",
                status: "completed",
                ...(finalText ? { detail: finalText } : {}),
              },
            });
            // Phi can start another assistant message after a queued steer.
            // It needs a new runtime item so its timestamp remains after the
            // steering prompt instead of extending the earlier response.
            active.assistantItemId = undefined;
            return;
          }
          case "tool_execution_start":
            yield* handleToolEvent(ctx, record, "start");
            return;
          case "tool_execution_update":
            yield* handleToolEvent(ctx, record, "update");
            return;
          case "tool_execution_end":
            yield* handleToolEvent(ctx, record, "end");
            return;
          case "extension_ui_request":
            yield* handleExtensionUiRequest(ctx, record);
            return;
          case "extension_error": {
            const message = phiRecordString(record, "error") ?? "Phi extension failed.";
            if (ctx.activeTurn) ctx.activeTurn.errorMessage = message;
            yield* emit({
              ...(yield* eventBase(ctx, ctx.activeTurn?.turnId)),
              type: "runtime.error",
              payload: { message, class: "provider_error" },
            });
            return;
          }
          case "response": {
            if (record["success"] !== false) return;
            yield* failSession(
              ctx,
              `Phi rejected ${phiRecordString(record, "command") ?? "a command"}: ${String(
                phiRecordField(record, "error") ?? "unknown error",
              )}`,
              "provider_error",
            );
            return;
          }
          case "auto_retry_start":
          case "summarization_retry_scheduled": {
            const active = yield* requireActiveTurn(ctx, type);
            if (!active) return;
            yield* emit({
              ...(yield* eventBase(ctx, active.turnId)),
              type: "runtime.warning",
              payload: {
                message:
                  phiRecordString(record, "errorMessage") ?? "Phi is retrying a transient error.",
              },
            });
            return;
          }
          case "compaction_start": {
            const active = yield* requireActiveTurn(ctx, type);
            if (!active) return;
            yield* emit({
              ...(yield* eventBase(ctx, active.turnId)),
              type: "item.started",
              itemId: RuntimeItemId.make(`phi-compaction:${active.turnId}`),
              payload: {
                itemType: "context_compaction",
                status: "inProgress",
                title: "Compacting context",
              },
            });
            return;
          }
          case "compaction_end": {
            const active = yield* requireActiveTurn(ctx, type);
            if (!active) return;
            yield* emit({
              ...(yield* eventBase(ctx, active.turnId)),
              type: "item.completed",
              itemId: RuntimeItemId.make(`phi-compaction:${active.turnId}`),
              payload: {
                itemType: "context_compaction",
                status: record["aborted"] === true ? "failed" : "completed",
                title: "Context compacted",
              },
            });
            return;
          }
          case "refusal_fallback":
          case "refusal_fallback_exhausted":
          case "refusal_fallback_restored":
          case "error_fallback":
          case "error_fallback_exhausted":
          case "error_fallback_restored": {
            // Model fallback is Phi-internal (`from`/`to` are `provider/id`
            // refs) but it is not P3-invisible: Phi can keep running the
            // fallback model. Adopt it as the session's model so the thread
            // stops claiming the model the user picked.
            const target = phiRecordString(record, "to");
            const fromModel = phiRecordString(record, "from");
            // `error_fallback` carries `reason`; `refusal_fallback` carries
            // `explanation` + `category` instead (phi agent-session.ts), so
            // reading only `reason` lost the why on every refusal.
            const reason =
              phiRecordString(record, "reason") ??
              phiRecordString(record, "explanation") ??
              phiRecordString(record, "category");
            const restored = type.endsWith("_restored");
            const exhausted = type.endsWith("_exhausted");
            // phi #44 reports the level the reroute actually applied (it
            // clamps to the fallback model's supported set); adopting it keeps
            // P3's cache honest so the next selection re-sends what is needed.
            const appliedLevel = phiRecordString(record, "thinkingLevel");
            if (appliedLevel) ctx.currentThinkingLevel = appliedLevel;
            // An error reroute is host-managed in RPC mode and clamps the
            // level, so P3 must re-assert its selection next turn even when the
            // slug it believes in never changed. A refusal escalation is sticky
            // in phi by design: adopt it, but do not force it back.
            if (type.startsWith("error_fallback")) ctx.modelAssertionStale = true;
            const previousModel = ctx.currentModel;
            if (target) yield* adoptPhiModel(ctx, target);
            const triedModels = phiRecordField(record, "tried");
            const tried = Array.isArray(triedModels)
              ? triedModels.filter((entry): entry is string => typeof entry === "string")
              : [];
            // `*_exhausted` carries `from` + `tried[]` and no `to`: there is no
            // model to name, so say what actually happened instead.
            const message = exhausted
              ? `Phi exhausted its fallback chain after ${fromModel ?? (previousModel || "the selected model")}${
                  tried.length > 0 ? ` (tried: ${tried.join(", ")})` : ""
                }`
              : target
                ? restored
                  ? `Phi restored ${target} after its fallback`
                  : `Phi rerouted to ${target}`
                : `Phi fallback: ${type}`;
            yield* emit({
              ...(yield* eventBase(ctx, ctx.activeTurn?.turnId)),
              type: "runtime.warning",
              payload: {
                message,
                detail: {
                  event: type,
                  ...((fromModel ?? previousModel) ? { from: fromModel ?? previousModel } : {}),
                  ...(target ? { to: target } : {}),
                  ...(reason ? { reason } : {}),
                  ...(tried.length > 0 ? { tried } : {}),
                },
              },
            });
            const rerouteFrom = fromModel ?? (previousModel || undefined);
            if (target && rerouteFrom && rerouteFrom !== target) {
              yield* emit({
                ...(yield* eventBase(ctx, ctx.activeTurn?.turnId)),
                type: "model.rerouted",
                payload: { fromModel: rerouteFrom, toModel: target, reason: reason ?? type },
              });
            }
            return;
          }
          case "agent_end":
          case "turn_end":
          case "queue_update":
          // Session auto-naming (`{ type, name }`); P3 owns thread titles.
          case "session_info_changed":
          // Extensions append custom entries (`pi.appendEntry`) at any time,
          // e.g. plannotator on resume/compaction, pi-web-access per fetch.
          // The one P3 reads is Phi's `workspace-state` record: its emitter
          // runs inside Phi's awaited `agent_settled` hook, so it lands here
          // just before `agent_settled` and is applied when the turn settles.
          case "entry_appended": {
            const workspaceState = phiWorkspaceStateFromEntryAppended(record);
            // An interrupted turn is not a hand-back; Phi still classifies
            // its partial output when the abort drains.
            if (!workspaceState || ctx.drainingInterruptedTurn) return;
            ctx.workspaceState = workspaceState;
            // Tolerate an emitter that writes after the settle: apply at once
            // rather than letting the record leak into the next turn.
            if (!ctx.activeTurn) yield* surfaceWorkspaceState(ctx);
            return;
          }
          // `set_thinking_level`/`set_model` announce the effective level;
          // remembering it keeps P3 from re-asserting a level Phi already has.
          case "thinking_level_changed": {
            const level = phiRecordString(record, "thinkingLevel");
            if (level) ctx.currentThinkingLevel = level;
            return;
          }
          case "bash_execution_update":
          case "auto_retry_end":
          case "summarization_retry_attempt_start":
          case "summarization_retry_finished":
            return;
          default:
            // Phi's RPC mode forwards every internal session event, and that
            // set grows with each Phi release and installed extension. An
            // unrecognized type is not a desync; only the transport (handled
            // in PhiRpc) and known events without a turn are fatal.
            yield* Effect.logWarning("Phi RPC: ignoring unknown record type", {
              threadId: ctx.threadId,
              type: type ?? "<missing>",
            });
        }
      });

    const runEventPump = (ctx: PhiSessionContext) =>
      Queue.take(ctx.rpc.events).pipe(
        Effect.flatMap((record) => processRecord(ctx, record)),
        Effect.forever,
        Effect.catch((error) => failSession(ctx, error.message)),
      );

    const runSuperviewPump = (ctx: PhiSessionContext, superview: PhiSuperviewListener) =>
      Queue.take(superview.events).pipe(
        Effect.flatMap((record) => processSuperviewRecord(ctx, record)),
        Effect.forever,
      );

    /**
     * Thinking levels the target model supports, read once per session from
     * Phi's model list. Phi is mid-migration between `thinkingLevels` and
     * `thinkingLevelMap`; `phiSupportedThinkingLevels` reads whichever it got.
     * A Phi that cannot answer leaves the map empty and P3 simply does not
     * derive a default.
     */
    const modelThinkingLevels = (
      ctx: PhiSessionContext,
      slug: string,
    ): Effect.Effect<ReadonlyArray<PhiThinkingLevel>> =>
      Effect.gen(function* () {
        if (!ctx.modelThinkingLevels) {
          const catalog = new Map<string, ReadonlyArray<PhiThinkingLevel>>();
          const response = yield* ctx.rpc
            .request({ type: "get_available_models" })
            .pipe(Effect.orElseSucceed(() => undefined));
          const models = phiRecordField(response, "models");
          if (!Array.isArray(models)) {
            // Cache the empty catalog as a sentinel so one unanswerable probe
            // does not repeat every turn - but say so, because from here on P3
            // silently stops deriving thinking levels for this session.
            yield* Effect.logWarning(
              "Phi RPC: no model list; thinking levels will not be derived",
              {
                threadId: ctx.threadId,
              },
            );
          }
          if (Array.isArray(models)) {
            for (const entry of models) {
              if (!isRecord(entry)) continue;
              const provider = phiRecordString(entry, "provider");
              const modelId = phiRecordString(entry, "id");
              if (!provider || !modelId) continue;
              catalog.set(
                `${provider}/${modelId}`,
                entry.reasoning === true ? phiSupportedThinkingLevels(entry) : [],
              );
              ctx.modelServiceTiers.set(`${provider}/${modelId}`, phiSupportedServiceTiers(entry));
            }
          }
          // Memoised either way: one attempt per session.
          ctx.modelThinkingLevels = catalog;
        }
        return ctx.modelThinkingLevels.get(slug) ?? [];
      });

    const applyModelSelection = (
      ctx: PhiSessionContext,
      selection: ModelSelection | undefined,
    ): Effect.Effect<void, ProviderAdapterRequestError | ProviderAdapterValidationError> =>
      Effect.gen(function* () {
        if (!selection) return;
        if (selection.instanceId !== boundInstanceId) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "setModel",
            issue: `Phi model selection is bound to '${selection.instanceId}', expected '${boundInstanceId}'.`,
          });
        }
        const target =
          selection.model === "default"
            ? ctx.nativeDefaultModel
            : parsePhiModelSlug(selection.model);
        if (!target) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "setModel",
            issue: "Phi model selection must be 'default' or use the 'provider/model' format.",
          });
        }
        const targetSlug = `${target.provider}/${target.modelId}`;
        const previousModel = ctx.currentModel;
        // Re-assert when P3's cache disagrees with Phi, or when Phi changed
        // something the cache cannot see (an error reroute clamps the thinking
        // level even if it lands back on the same model). `set_model` is *not*
        // free: phi's AgentSession.setModel appends a `model_change` entry to
        // the session JSONL on every call, and an unconditional re-assert also
        // fights phi's sticky refusal escalation - it would put the model that
        // just refused back in front of the same prompt, once per turn.
        const needsAssertion = ctx.currentModel !== targetSlug || ctx.modelAssertionStale;
        ctx.modelAssertionStale = false;
        if (needsAssertion) {
          // The answer is the full Model object; its `contextWindow` is the
          // ceiling the composer meter shows for this thread from now on.
          const selected = yield* ctx.rpc
            .request({
              type: "set_model",
              provider: target.provider,
              modelId: target.modelId,
              persist: false,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapterRequestError({
                    provider: PROVIDER,
                    method: "set_model",
                    detail: cause.message,
                    cause,
                  }),
              ),
            );
          ctx.contextWindowTokens = phiContextWindow(selected) ?? ctx.contextWindowTokens;
        }
        if (previousModel !== targetSlug) {
          ctx.currentModel = targetSlug;
          // `turn.started` reports `session.model`; keep it in step with what
          // was just set so the chat never claims one model while Phi runs
          // another. Announce the switch once the session is live (start-up
          // selection is not a change the user needs told about).
          ctx.session = { ...ctx.session, model: targetSlug, updatedAt: yield* nowIso };
          if (previousModel && ctx.session.status !== "connecting") {
            yield* emit({
              ...(yield* eventBase(ctx, ctx.activeTurn?.turnId)),
              type: "runtime.warning",
              payload: {
                message: `Phi model changed: ${previousModel} → ${targetSlug}`,
                detail: { from: previousModel, to: targetSlug },
              },
            });
          }
        }
        const selectedLevel = getModelSelectionStringOptionValue(selection, "thinkingLevel");
        // `set_model` and `set_thinking_level` are separate RPCs, and Phi keeps
        // the session's level across a model switch. A selection without a
        // level therefore used to leak the previous model's level onto the new
        // one - the gateway answers that with `Invalid effort level`. Resolve
        // the new model's own default instead and send it alongside, but only
        // when the model actually moved: deriving a level on every turn would
        // overwrite the level the user set on the Phi side with P3's guess.
        const thinkingLevel =
          selectedLevel ??
          (needsAssertion
            ? phiDefaultThinkingLevel(yield* modelThinkingLevels(ctx, targetSlug))
            : undefined);
        // A model switch re-clamps the level on Phi's side, so it is always
        // re-sent there; an unchanged model only needs the RPC when the level
        // P3 last saw differs from the one being asked for.
        if (thinkingLevel && (needsAssertion || thinkingLevel !== ctx.currentThinkingLevel)) {
          yield* ctx.rpc.request({ type: "set_thinking_level", level: thinkingLevel }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "set_thinking_level",
                  detail: cause.message,
                  cause,
                }),
            ),
          );
          ctx.currentThinkingLevel = thinkingLevel;
        }
        const selectedTier = getModelSelectionStringOptionValue(selection, "serviceTier");
        if (selectedTier !== undefined || ctx.currentServiceTier !== undefined) {
          // Reuse the session's catalog probe. No tier RPC goes to older Phi
          // builds; a stale Fast pick on an unsupported model resolves to Standard.
          yield* modelThinkingLevels(ctx, targetSlug);
          const tiers = ctx.modelServiceTiers.get(targetSlug) ?? [];
          const tier =
            selectedTier === "fast" && tiers.includes("default") && tiers.includes("fast")
              ? "fast"
              : "default";
          if (
            (tiers.includes("default") || ctx.currentServiceTier !== undefined) &&
            tier !== ctx.currentServiceTier
          ) {
            yield* ctx.rpc.request({ type: "set_service_tier", tier }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapterRequestError({
                    provider: PROVIDER,
                    method: "set_service_tier",
                    detail: cause.message,
                    cause,
                  }),
              ),
            );
            ctx.currentServiceTier = tier;
          }
        }
      });

    const startSession: PhiAdapterShape["startSession"] = (input) =>
      Effect.gen(function* () {
        if (input.provider !== undefined && input.provider !== PROVIDER) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startSession",
            issue: `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
          });
        }
        if (!input.cwd?.trim()) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startSession",
            issue: "cwd is required and must be non-empty.",
          });
        }
        if (!resolvedLaunchArgs.ok) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "startSession",
            issue: resolvedLaunchArgs.message,
          });
        }
        const existing = sessions.get(input.threadId);
        if (existing) yield* stopContext(existing);

        const cwd = path.resolve(input.cwd.trim());
        const sessionScope = yield* Scope.make("sequential");
        let scopeTransferred = false;
        let startupContext: PhiSessionContext | undefined;
        yield* Effect.addFinalizer(() =>
          scopeTransferred
            ? Effect.void
            : startupContext
              ? stopContext(startupContext)
              : Scope.close(sessionScope, Exit.void),
        );
        const mcpSession = McpProviderSession.readMcpProviderSession(input.threadId);
        // Live subagent state rides Phi's superview transport; without a
        // listener P3 still learns spawn/completion from the RPC stream.
        const superview = yield* superviewFactory({ sessionKey: yield* uuid }).pipe(
          Effect.provideService(Scope.Scope, sessionScope),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.tapError((error) =>
            Effect.logWarning("Phi superview listener unavailable; subagent progress degraded", {
              threadId: input.threadId,
              detail: error.message,
            }),
          ),
          Effect.option,
          Effect.map((listener) => (listener._tag === "Some" ? listener.value : undefined)),
        );
        // Exowatt: read per session, so re-configuring the feads token in
        // Settings takes effect on the next thread instead of at restart.
        const p3Feads = yield* feadsCredential;
        const launch = buildPhiRpcLaunch({
          binaryPath: settings.binaryPath,
          launchArgs: resolvedLaunchArgs.args,
          environment: {
            ...environment,
            ...phiFeadsEnvironment({ environment, p3Feads }),
            P3_PHI_RUNTIME_MODE: input.runtimeMode,
            PHI_MCP_BROWSER_AUTH: "1",
            ...(mcpSession
              ? {
                  P3_PHI_MCP_ENDPOINT: mcpSession.endpoint,
                  P3_PHI_MCP_AUTHORIZATION: mcpSession.authorizationHeader,
                  [P3_PHI_THREAD_TOOLS_ENV]: mcpSession.capabilities.has(
                    EXOWATT_THREADS_MCP_CAPABILITY,
                  )
                    ? "1"
                    : "0",
                }
              : {}),
            ...(superview
              ? {
                  PI_SUPERVIEW_SOCKET_PATH: superview.socketPath,
                  PI_SUPERVIEW_SPOOL_PATH: superviewSpoolPath,
                }
              : {}),
          },
          runtimeExtensionPath,
        });
        const rpc = yield* connectionFactory({ ...launch, cwd }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner),
          Effect.provideService(Scope.Scope, sessionScope),
          Effect.mapError(
            (cause) =>
              new ProviderAdapterProcessError({
                provider: PROVIDER,
                threadId: input.threadId,
                detail: cause.message,
                cause,
              }),
          ),
        );
        const initialState = yield* rpc.request({ type: "get_state" }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapterProcessError({
                provider: PROVIDER,
                threadId: input.threadId,
                detail: cause.message,
                cause,
              }),
          ),
        );
        const stateModel = modelFromState(initialState);
        const timestamp = yield* nowIso;
        const ctx: PhiSessionContext = {
          threadId: input.threadId,
          scope: sessionScope,
          rpc,
          superview,
          session: {
            provider: PROVIDER,
            providerInstanceId: boundInstanceId,
            status: "connecting",
            runtimeMode: input.runtimeMode,
            cwd,
            ...(stateModel ? { model: `${stateModel.provider}/${stateModel.modelId}` } : {}),
            threadId: input.threadId,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          nativeDefaultModel: stateModel,
          currentModel: stateModel ? `${stateModel.provider}/${stateModel.modelId}` : "",
          currentThinkingLevel: undefined,
          currentServiceTier: phiRecordString(initialState, "serviceTier"),
          modelServiceTiers: new Map(),
          modelAssertionStale: false,
          modelThinkingLevels: undefined,
          contextWindowTokens: stateModel?.contextWindow,
          usageTotals: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
          activeTurn: undefined,
          drainingInterruptedTurn: false,
          pendingInputDeliveries: [],
          pendingUi: new Map(),
          workspaceState: undefined,
          subagents: new Map(),
          turns: [],
          eventFiber: undefined,
          stopped: false,
        };
        startupContext = ctx;
        // The session scope is transferred to the adapter only after this
        // startup path returns successfully. If any later RPC fails or this
        // effect is interrupted, the exit-aware finalizer stops the context
        // before the scope can be adopted by recovery.
        yield* Effect.addFinalizer((exit) =>
          Exit.isSuccess(exit) || startupContext === undefined
            ? Effect.void
            : stopContext(startupContext),
        );
        sessions.set(input.threadId, ctx);
        scopeTransferred = true;
        ctx.eventFiber = yield* runEventPump(ctx).pipe(Effect.forkIn(sessionScope));
        if (superview) {
          yield* runSuperviewPump(ctx, superview).pipe(Effect.forkIn(sessionScope));
        }
        yield* rpc.exited.pipe(
          Effect.flatMap((code) =>
            ctx.stopped
              ? Effect.void
              : failSession(ctx, `Phi process exited unexpectedly with code ${code}.`),
          ),
          Effect.catch((error) => failSession(ctx, error.message)),
          Effect.forkIn(sessionScope),
        );

        const resume = parseResumeCursor(input.resumeCursor);
        if (resume) {
          const switched = yield* rpc
            .request({ type: "switch_session", sessionPath: resume.sessionPath })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapterRequestError({
                    provider: PROVIDER,
                    method: "switch_session",
                    detail: cause.message,
                    cause,
                  }),
              ),
            );
          if (isRecord(switched) && switched.cancelled === true) {
            yield* stopContext(ctx);
            return yield* new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "switch_session",
              detail: "A Phi extension cancelled session resume.",
            });
          }
          const resumedState = yield* rpc.request({ type: "get_state" }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "get_state",
                  detail: cause.message,
                  cause,
                }),
            ),
          );
          const resumedModel = modelFromState(resumedState);
          ctx.nativeDefaultModel = resumedModel;
          ctx.currentModel = resumedModel ? `${resumedModel.provider}/${resumedModel.modelId}` : "";
          ctx.currentServiceTier = phiRecordString(resumedState, "serviceTier");
        }
        if (input.title?.trim()) {
          yield* rpc
            .request({ type: "set_session_name", name: input.title.trim() })
            .pipe(Effect.ignore);
        }
        yield* applyModelSelection(ctx, input.modelSelection);
        const readyState = yield* rpc.request({ type: "get_state" }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "get_state",
                detail: cause.message,
                cause,
              }),
          ),
        );
        const readyModel = modelFromState(readyState);
        ctx.session = {
          ...ctx.session,
          status: "ready",
          ...(readyModel ? { model: `${readyModel.provider}/${readyModel.modelId}` } : {}),
          ...(stateResumeCursor(readyState) ? { resumeCursor: stateResumeCursor(readyState) } : {}),
          updatedAt: yield* nowIso,
        };
        yield* emit({
          ...(yield* eventBase(ctx)),
          type: "session.started",
          payload: { resume: ctx.session.resumeCursor },
        });
        yield* emit({
          ...(yield* eventBase(ctx)),
          type: "thread.started",
          payload: {
            providerThreadId:
              phiRecordString(readyState, "sessionId") ??
              stateResumeCursor(readyState)?.sessionPath,
          },
        });
        // Exowatt: which MCP servers Phi loaded and which need a login (`phi
        // mcp status --json` answers from its sidecar in milliseconds, no
        // probe), so the composer can offer Connect. Off the start path; a Phi
        // too old to answer stays silent.
        yield* ExowattHarnessConfig.getHarnessMcpRuntimeStatus(
          { harness: "phi" },
          settings.binaryPath,
        ).pipe(
          Effect.flatMap((status) => {
            const servers = runtimeStatusEntries(status);
            if (servers.length === 0 || ctx.stopped) return Effect.void;
            return Effect.gen(function* () {
              yield* emit({
                ...(yield* eventBase(ctx)),
                type: "exowatt.mcp-servers.updated",
                payload: { harness: "phi", source: "status-probe", partial: false, servers },
              });
            });
          }),
          Effect.ignore,
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner),
          Effect.provideService(
            HarnessLaunchEnvironment.HarnessLaunchEnvironment,
            harnessLaunchEnvironment,
          ),
          Effect.forkIn(sessionScope),
        );
        return ctx.session;
      }).pipe(Effect.scoped);

    const supportsLiveModelSync = options.supportsLiveModelSync ?? Effect.succeed(true);
    const setModelSelection: NonNullable<PhiAdapterShape["setModelSelection"]> = (input) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(input.threadId);
        // Exowatt: Phi builds before MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION accept
        // `persist: false` and persist anyway, overwriting the user's default
        // model. Leave the RPC alone on those builds; sendTurn applies the
        // selection with the next message, exactly as before live sync existed.
        if (!(yield* supportsLiveModelSync)) {
          yield* Effect.logDebug(
            "Phi predates live model sync; applying the model on the next turn.",
            {
              threadId: input.threadId,
              model: input.modelSelection.model,
            },
          );
          return { ...ctx.session };
        }
        yield* applyModelSelection(ctx, input.modelSelection);
        return { ...ctx.session };
      });

    const sendTurn: PhiAdapterShape["sendTurn"] = (input) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(input.threadId);
        const text = input.input?.trim();
        const attachments = input.attachments ?? [];
        if (!text && attachments.length === 0) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "sendTurn",
            issue: "Phi turns require text input or at least one attachment.",
          });
        }
        const steering = ctx.activeTurn !== undefined;
        // A steer joins the turn Phi is already running: switching the model
        // (or its thinking level) underneath that loop changes what answers the
        // rest of it, and can yank a rerouted turn back onto the model that
        // just failed. Model changes land with the next turn instead.
        if (!steering) yield* applyModelSelection(ctx, input.modelSelection);
        const turnId = ctx.activeTurn?.turnId ?? TurnId.make(yield* uuid);
        if (!ctx.activeTurn) {
          yield* supersedeWorkspaceState(ctx);
          ctx.activeTurn = {
            turnId,
            interrupted: false,
            assistantItemId: undefined,
            assistantMessageIndex: 0,
            assistantText: "",
            errorMessage: undefined,
            lastModelError: undefined,
            servedModelNotices: new Set(),
          };
          ctx.session = {
            ...ctx.session,
            status: "running",
            activeTurnId: turnId,
            updatedAt: yield* nowIso,
          };
          yield* emit({
            ...(yield* eventBase(ctx, turnId)),
            type: "turn.started",
            payload: {
              ...(ctx.session.model ? { model: ctx.session.model } : {}),
              ...(getModelSelectionStringOptionValue(input.modelSelection, "thinkingLevel")
                ? {
                    effort: getModelSelectionStringOptionValue(
                      input.modelSelection,
                      "thinkingLevel",
                    ),
                  }
                : {}),
            },
          });
        }
        const images = [];
        for (const attachment of attachments) {
          if (attachment.type !== "image") continue;
          const attachmentPath = resolveAttachmentPath({
            attachmentsDir: serverConfig.attachmentsDir,
            attachment,
          });
          if (!attachmentPath) {
            return yield* new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "attachment/read",
              detail: `Image attachment '${attachment.name}' is not available.`,
            });
          }
          const data = yield* fileSystem.readFile(attachmentPath).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "attachment/read",
                  detail: `Failed to read image attachment '${attachment.name}'.`,
                  cause,
                }),
            ),
          );
          images.push({
            type: "image",
            data: Buffer.from(data).toString("base64"),
            mimeType: attachment.mimeType,
          });
        }
        if (input.messageId)
          ctx.pendingInputDeliveries.push({
            messageId: input.messageId,
            text: text || "Please inspect the attached image.",
          });
        yield* ctx.rpc
          .request({
            type: "prompt",
            ...(steering ? { streamingBehavior: "steer" } : {}),
            message: text || "Please inspect the attached image.",
            ...(images.length > 0 ? { images } : {}),
          })
          .pipe(
            Effect.tapError(() =>
              Effect.sync(() => {
                const index = ctx.pendingInputDeliveries.findIndex(
                  (pending) => pending.messageId === input.messageId,
                );
                if (index >= 0) ctx.pendingInputDeliveries.splice(index, 1);
              }),
            ),
            Effect.mapError(
              (cause) =>
                new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: steering ? "steer" : "prompt",
                  detail: cause.message,
                  cause,
                }),
            ),
          );
        return {
          threadId: input.threadId,
          turnId,
          ...(ctx.session.resumeCursor ? { resumeCursor: ctx.session.resumeCursor } : {}),
        };
      });

    const interruptTurn: PhiAdapterShape["interruptTurn"] = (threadId, turnId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const active = ctx.activeTurn;
        if (!active || (turnId !== undefined && active.turnId !== turnId)) return;
        active.interrupted = true;
        yield* failUnconfirmedInputs(
          ctx,
          "Stopped before Phi confirmed delivery. Check the conversation before retrying.",
        );
        yield* ctx.rpc.request({ type: "abort" }, 10_000).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "abort",
                detail: cause.message,
                cause,
              }),
          ),
        );
        ctx.activeTurn = undefined;
        ctx.drainingInterruptedTurn = true;
        const { activeTurnId: _activeTurnId, ...session } = ctx.session;
        ctx.session = { ...session, status: "ready", updatedAt: yield* nowIso };
        yield* emit({
          ...(yield* eventBase(ctx, active.turnId)),
          type: "turn.completed",
          payload: { state: "interrupted", stopReason: "aborted" },
        });
      });

    const respondToRequest: PhiAdapterShape["respondToRequest"] = (threadId, requestId, decision) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingUi.get(requestId);
        if (!pending || pending.method !== "confirm") {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "extension_ui_response",
            detail: `Unknown pending approval request: ${requestId}`,
          });
        }
        ctx.pendingUi.delete(requestId);
        yield* ctx.rpc
          .send({
            type: "extension_ui_response",
            id: pending.phiRequestId,
            ...(decision === "cancel"
              ? { cancelled: true }
              : { confirmed: decision === "accept" || decision === "acceptForSession" }),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "extension_ui_response",
                  detail: cause.message,
                  cause,
                }),
            ),
          );
        yield* emit({
          ...(yield* eventBase(ctx, ctx.activeTurn?.turnId)),
          type: "request.resolved",
          requestId: RuntimeRequestId.make(requestId),
          payload: {
            requestType: "command_execution_approval",
            decision,
          },
        });
      });

    const respondToUserInput: PhiAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      answers,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingUi.get(requestId);
        if (!pending || pending.method === "confirm") {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "extension_ui_response",
            detail: `Unknown pending user-input request: ${requestId}`,
          });
        }
        ctx.pendingUi.delete(requestId);
        const answer = answers["value"];
        yield* ctx.rpc
          .send({
            type: "extension_ui_response",
            id: pending.phiRequestId,
            ...(typeof answer === "string" ? { value: answer } : { cancelled: true }),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "extension_ui_response",
                  detail: cause.message,
                  cause,
                }),
            ),
          );
        yield* emit({
          ...(yield* eventBase(ctx, ctx.activeTurn?.turnId)),
          type: "user-input.resolved",
          requestId: RuntimeRequestId.make(requestId),
          payload: { answers },
        });
      });

    const stopSession: PhiAdapterShape["stopSession"] = (threadId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        yield* stopContext(ctx);
        yield* emit({
          ...(yield* eventBase(ctx)),
          type: "session.exited",
          payload: { reason: "Session stopped.", recoverable: false, exitKind: "graceful" },
        });
      });

    const readThread: PhiAdapterShape["readThread"] = (threadId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const messages = yield* ctx.rpc.request({ type: "get_messages" }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "get_messages",
                detail: cause.message,
                cause,
              }),
          ),
        );
        return {
          threadId,
          turns:
            ctx.turns.length > 0
              ? ctx.turns
              : [
                  {
                    id: TurnId.make(`phi-snapshot-${threadId}`),
                    items: Array.isArray(phiRecordField(messages, "messages"))
                      ? (phiRecordField(messages, "messages") as Array<unknown>)
                      : [],
                  },
                ],
        };
      });

    const rollbackThread: PhiAdapterShape["rollbackThread"] = (threadId, numTurns) =>
      Effect.gen(function* () {
        yield* requireSession(threadId);
        if (!Number.isInteger(numTurns) || numTurns < 1) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "rollbackThread",
            issue: "numTurns must be an integer >= 1.",
          });
        }
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "rollbackThread",
          detail:
            "Provider-side rollback is unavailable in the temporary Phi stable adapter; use P3 checkpoints.",
        });
      });

    const stopAll: PhiAdapterShape["stopAll"] = () =>
      Effect.forEach([...sessions.values()], stopContext, {
        concurrency: "unbounded",
        discard: true,
      });

    yield* Effect.addFinalizer(() =>
      stopAll().pipe(
        Effect.ignore,
        Effect.tap(() => PubSub.shutdown(runtimeEvents)),
      ),
    );

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
        standaloneModelSelection: true,
      },
      startSession,
      sendTurn,
      setModelSelection,
      interruptTurn,
      respondToRequest,
      respondToUserInput,
      stopSession,
      listSessions: () =>
        Effect.sync(() => [...sessions.values()].map((ctx) => ({ ...ctx.session }))),
      hasSession: (threadId) => Effect.sync(() => sessions.has(threadId)),
      readThread,
      rollbackThread,
      stopAll,
      streamEvents: Stream.fromPubSub(runtimeEvents),
    } satisfies PhiAdapterShape;
  });
}
