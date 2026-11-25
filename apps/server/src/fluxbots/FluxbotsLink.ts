/**
 * Exowatt: the FluxBots local link (`p3`), on `FluxbotsService`'s token and address; it keeps
 * only its link id and thread ledger. The client runs while `exowattFluxbotsLink.enabled` and a
 * token say so, and restarts when the shared token or address changes.
 * @module FluxbotsLink
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- synchronous ids for P3 commands and messages.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import {
  awaitingHumanQuestion,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_SERVER_SETTINGS,
  EXOWATT_FLUXBOTS_LINK_NAME,
  ExowattFluxbotsError,
  type ExowattFluxbotsLinkAccess,
  type ExowattFluxbotsLinkBotsResult,
  type ExowattFluxbotsLinkConfigureInput,
  type ExowattFluxbotsLinkSettings,
  type ExowattFluxbotsLinkStatus,
  type ExowattFluxbotsSetAccessInput,
  type ExowattFluxbotsSetGrantInput,
  MessageId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  readThreadsPendingRequests,
  threadsThreadState,
} from "../mcp/toolkits/threads/threadState.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import type { ProjectionTimelinePage } from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  subscribeBeforeSnapshot,
  type SnapshotSubscription,
} from "../utils/subscribeBeforeSnapshot.ts";
import {
  createFluxbotsApi,
  describeFluxbotsFailure,
  type FluxbotsApi,
  FluxbotsApiError,
} from "./FluxbotsApi.ts";
import {
  FLUXBOTS_NOT_CONFIGURED,
  type FluxbotsCredential,
  redactFluxbotsSecrets,
} from "./FluxbotsConfig.ts";
import {
  type LinkClientHandle,
  type LinkClientStatus,
  readLinkGrants,
  startLinkClient,
} from "./FluxbotsLinkClient.ts";
import type {
  LinkContactEntry,
  LinkThreadHost,
  LinkThreadMessage,
  LinkThreadSummary,
} from "./FluxbotsLinkTools.ts";
import * as FluxbotsService from "./FluxbotsService.ts";

/** The registered link id survives restarts so a revoke made while P3 was down holds. */
const FLUXBOTS_LINK_ID_SECRET = "exowatt-fluxbots-link-id";
/** `{ [linkId]: { [threadId]: botId } }`, newest last: a bot reads only threads it started there. */
const FLUXBOTS_LINK_THREADS_SECRET = "exowatt-fluxbots-link-threads";
const LINK_THREADS_KEPT = 1_000;
const LINK_LEDGERS_KEPT = 8;
/** How far back contact detection reads a thread's history (messages and activity items). */
const CONTACT_SCAN_ITEMS = 200;
/** A tool-call payload longer than this is read only up to here for a mention. */
const CONTACT_PAYLOAD_MAX = 8_000;
/** How many threads waiting on user input list/search read for the open question. */
const PENDING_QUESTION_READS = 50;

/** Only a FluxBots MCP tool call (`mcp__fluxbots__chat`, `fluxbots_message_bot`, …) is a thread reaching a bot. */
const FLUXBOTS_TOOL = /fluxbots/i;

/** A FluxBots tool call's input as contact detection reads it (never its output). */
const payloadText = (input: unknown) => {
  try {
    if (typeof input === "string") return input.slice(0, CONTACT_PAYLOAD_MAX);
    return (JSON.stringify(input) ?? "").slice(0, CONTACT_PAYLOAD_MAX);
  } catch {
    return "";
  }
};

type LinkOrchestrationHost = Omit<
  LinkThreadHost,
  "linkThreadStarter" | "rememberLinkThread" | "linkThreadWarning" | "accessFor" | "audit"
>;

export class FluxbotsLink extends Context.Service<
  FluxbotsLink,
  {
    readonly status: Effect.Effect<ExowattFluxbotsLinkStatus>;
    readonly subscribeStatus: Effect.Effect<
      SnapshotSubscription<ExowattFluxbotsLinkStatus>,
      never,
      Scope.Scope
    >;
    readonly configure: (
      input: ExowattFluxbotsLinkConfigureInput,
    ) => Effect.Effect<ExowattFluxbotsLinkStatus, ExowattFluxbotsError>;
    readonly listBots: () => Effect.Effect<ExowattFluxbotsLinkBotsResult, ExowattFluxbotsError>;
    readonly setGrant: (
      input: ExowattFluxbotsSetGrantInput,
    ) => Effect.Effect<ExowattFluxbotsLinkStatus, ExowattFluxbotsError>;
    /** The bot's access level here; P3 enforces it on every call, on top of the grant. */
    readonly setAccess: (
      input: ExowattFluxbotsSetAccessInput,
    ) => Effect.Effect<ExowattFluxbotsLinkStatus, ExowattFluxbotsError>;
    /** Follow the setting and the shared credential: connect while both say so. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/fluxbots/FluxbotsLink") {}

interface LinkState {
  /** The sidebar's token and address (`FluxbotsService.resolveCredential`), kept current. */
  readonly credential: FluxbotsCredential;
  readonly linkId: string | null;
  readonly settings: ExowattFluxbotsLinkSettings;
  readonly client: LinkClientStatus | null;
}

export interface FluxbotsLinkOptions {
  /** The orchestration seam: P3's services in the server, a fake in tests. */
  readonly host: LinkOrchestrationHost;
  readonly fetch?: typeof globalThis.fetch;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const failure = (operation: string, reason: string) =>
  new ExowattFluxbotsError({ operation, reason: redactFluxbotsSecrets(reason) });

const describeError = (error: unknown) =>
  error instanceof FluxbotsApiError
    ? describeFluxbotsFailure(error.failure)
    : error instanceof Error
      ? error.message
      : String(error);

const decodeText = (bytes: Option.Option<Uint8Array>) =>
  Option.match(bytes, {
    onNone: () => null,
    onSome: (value) => new TextDecoder().decode(value).trim() || null,
  });

/** linkId → threadId → the bot that started it; `null` for a record that predates bot ids. */
type LinkThreadLedgers = Map<string, Map<string, string | null>>;

const parseLinkThreads = (text: string | null): LinkThreadLedgers => {
  const ledgers: LinkThreadLedgers = new Map();
  if (text === null) return ledgers;
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return ledgers;
    for (const [linkId, threads] of Object.entries(value)) {
      if (Array.isArray(threads)) {
        // The first format listed thread ids only.
        const ids = threads.filter((id): id is string => typeof id === "string");
        ledgers.set(linkId, new Map(ids.map((id) => [id, null])));
      } else if (threads !== null && typeof threads === "object") {
        ledgers.set(
          linkId,
          new Map(
            Object.entries(threads).map(([id, botId]) => [
              id,
              typeof botId === "string" ? botId : null,
            ]),
          ),
        );
      }
    }
  } catch {
    return ledgers;
  }
  return ledgers;
};

const encodeLinkThreads = (ledgers: LinkThreadLedgers) =>
  new TextEncoder().encode(
    JSON.stringify(
      Object.fromEntries(
        [...ledgers].map(([linkId, threads]) => [linkId, Object.fromEntries(threads)]),
      ),
    ),
  );

type TimelineRow = ProjectionTimelinePage["items"][number];

/**
 * Contact is what the thread itself said: the owner's messages and its FluxBots tool calls.
 * Never assistant text, tool results (they can echo other threads, as a steward listing them
 * does) or agent-authored messages: a bot's own send_message names it, so counting it would
 * keep contact after the owner lowered the bot's access.
 */
export function contactRowsOf(items: ReadonlyArray<TimelineRow>) {
  const entries: Array<LinkContactEntry> = [];
  /** Messages whose text the page left out, to read from their source thread. */
  const omitted = new Map<ThreadId, Array<MessageId>>();
  for (const row of items) {
    const { item } = row;
    if (item.type === "user_message") {
      if (item.createdBy !== "user") continue;
      if (item.textOmitted === true) {
        omitted.set(row.sourceThreadId, [
          ...(omitted.get(row.sourceThreadId) ?? []),
          item.messageId,
        ]);
      } else {
        entries.push({ kind: "text", text: item.text });
      }
    } else if (item.type === "dynamic_tool" && FLUXBOTS_TOOL.test(item.toolName ?? "")) {
      entries.push({ kind: "payload", text: payloadText(item.input) });
    }
  }
  return { entries, omitted };
}

/**
 * A `messages` timeline page's message rows and its cursor. Other rows (proposed plans) use up
 * the page too, so the cursor is the page's oldest position, never the oldest message's.
 */
export function messagePageOf(page: Pick<ProjectionTimelinePage, "items" | "hasEarlier">) {
  const rows = page.items.flatMap((row) =>
    row.item.type === "user_message" || row.item.type === "assistant_message"
      ? [{ row, messageId: row.item.messageId }]
      : [],
  );
  const oldest = page.items.reduce<number | null>(
    (min, row) => (min === null || row.position < min ? row.position : min),
    null,
  );
  const hasMore = page.hasEarlier && oldest !== null;
  return { rows, hasMore, before: hasMore ? oldest : null };
}

/** A UUID-shaped id fixed by `key`, so a replayed launch reuses its command and thread ids. */
const stableUuid = (key: string) => {
  const hex = NodeCrypto.createHash("sha256").update(key).digest("hex");
  const variant = ((Number.parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const deviceName = () => NodeOS.hostname().replace(/\.local$/, "");

/** P3's orchestration, as the three link tools reach it. */
const makeLiveHost = Effect.gen(function* () {
  const services = yield* Effect.context<
    | ProjectService.ProjectService
    | ThreadManagement.ThreadManagementService
    | ThreadLaunch.ThreadLaunchService
    | ThreadSearch.ThreadSearch
    | ServerSettings.ServerSettingsService
  >();
  const run = Effect.runPromiseWith(services);
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;

  const listProjects: LinkThreadHost["listProjects"] = () =>
    run(
      Effect.gen(function* () {
        const shells = yield* (yield* ProjectService.ProjectService).listShells();
        return shells.map((shell) => ({
          id: shell.id,
          title: shell.title,
          workspaceRoot: shell.workspaceRoot,
        }));
      }),
    );

  const summaryOf = (
    shell: OrchestrationV2ThreadShell,
    projectTitle: string | null,
    question: string | null = awaitingHumanQuestion(shell),
  ): LinkThreadSummary => ({
    threadId: shell.id,
    title: shell.title,
    projectId: shell.projectId,
    projectTitle,
    state: threadsThreadState(shell),
    settled: shell.settledOverride === "settled" || shell.settledAt !== null,
    updatedAt: DateTime.formatIso(shell.updatedAt),
    awaitingQuestion: question,
  });

  const projectTitles = Effect.gen(function* () {
    const shells = yield* (yield* ProjectService.ProjectService).listShells();
    return new Map(shells.map((shell) => [shell.id as string, shell.title]));
  });

  /** A live thread's shell, `null` once deleted or never here. */
  const liveShell = Effect.fn("FluxbotsLink.liveShell")(function* (threadId: string) {
    const shell = yield* (yield* ThreadManagement.ThreadManagementService).getThreadShell(
      ThreadId.make(threadId),
    );
    return shell === null || shell.deletedAt !== null ? null : shell;
  });

  const viewOf = Effect.fn("FluxbotsLink.viewOf")(function* (shell: OrchestrationV2ThreadShell) {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const project = yield* (yield* ProjectService.ProjectService).getShell(shell.projectId);
    const messages =
      shell.latestRunId === null
        ? []
        : (yield* threads.getProjectThreadRecords(
            { projectId: shell.projectId, threadId: shell.id },
            ["messages"],
            { messageRoles: ["assistant"], messageRunIds: [shell.latestRunId] },
          )).messages;
    const last = messages.findLast((message) => message.role === "assistant");
    // The first open question or approval, else the hand-back question; cheap when none.
    const pending = yield* readThreadsPendingRequests(shell);
    return {
      ...summaryOf(
        shell,
        Option.isSome(project) ? project.value.title : null,
        pending[0]?.prompt ?? null,
      ),
      createdAt: DateTime.formatIso(shell.createdAt),
      createdBy: shell.createdBy,
      creationSource: shell.creationSource,
      lastAssistantMessage: last?.text ?? null,
    };
  });

  /**
   * Summaries carrying an open provider question as `viewOf` does. Only shells waiting on user
   * input are read, the most recently updated `PENDING_QUESTION_READS` of them.
   */
  const summariesOf = Effect.fn("FluxbotsLink.summariesOf")(function* (
    shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) {
    const titles = yield* projectTitles;
    const asking = shells
      .filter((shell) => shell.pendingRuntimeRequest?.kind === "user_input")
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
      )
      .slice(0, PENDING_QUESTION_READS);
    const questions = new Map<string, string>();
    for (const shell of asking) {
      const pending = yield* readThreadsPendingRequests(shell);
      const question = pending.find((request) => request.kind === "question");
      if (question !== undefined) questions.set(shell.id, question.prompt);
    }
    return shells.map((shell) =>
      summaryOf(
        shell,
        titles.get(shell.projectId) ?? null,
        questions.get(shell.id) ?? awaitingHumanQuestion(shell),
      ),
    );
  });

  const threadStatus: LinkThreadHost["threadStatus"] = (threadId) =>
    run(
      Effect.gen(function* () {
        const shell = yield* liveShell(threadId);
        return shell === null ? null : yield* viewOf(shell);
      }),
    );

  const threadContact: LinkThreadHost["threadContact"] = (threadId) =>
    run(
      Effect.gen(function* () {
        const shell = yield* liveShell(threadId);
        if (shell === null) return null;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const page = yield* threads.getTimelinePage(shell.id, {
          beforePosition: Number.POSITIVE_INFINITY,
          limit: CONTACT_SCAN_ITEMS,
          view: "activity",
        });
        const { entries, omitted } = contactRowsOf(page.items);
        for (const [sourceThreadId, messageIds] of omitted) {
          const { messages } = yield* threads.getThreadRecords(sourceThreadId, ["messages"], {
            messageIds,
          });
          for (const message of messages) entries.push({ kind: "text", text: message.text });
        }
        return entries;
      }),
    );

  const readThread: LinkThreadHost["readThread"] = (threadId, options) =>
    run(
      Effect.gen(function* () {
        const shell = yield* liveShell(threadId);
        if (shell === null) return null;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const page = yield* threads.getTimelinePage(shell.id, {
          beforePosition: options.before ?? Number.POSITIVE_INFINITY,
          limit: options.limit,
          view: "messages",
        });
        const { rows, hasMore, before } = messagePageOf(page);
        const bySource = new Map<ThreadId, Array<MessageId>>();
        for (const { row, messageId } of rows) {
          bySource.set(row.sourceThreadId, [
            ...(bySource.get(row.sourceThreadId) ?? []),
            messageId,
          ]);
        }
        const texts = new Map<
          MessageId,
          { role: LinkThreadMessage["role"]; text: string; createdAt: string }
        >();
        for (const [sourceThreadId, messageIds] of bySource) {
          const { messages } = yield* threads.getThreadRecords(sourceThreadId, ["messages"], {
            messageIds,
          });
          for (const message of messages) {
            texts.set(message.id, {
              role: message.role,
              text: message.text,
              createdAt: DateTime.formatIso(message.createdAt),
            });
          }
        }
        const messages: Array<LinkThreadMessage> = rows
          .flatMap(({ row, messageId }) => {
            const message = texts.get(messageId);
            return message === undefined ? [] : [{ ...message, position: row.position }];
          })
          .toSorted((left, right) => left.position - right.position);
        return { view: yield* viewOf(shell), messages, hasMore, before };
      }),
    );

  const sendMessage: LinkThreadHost["sendMessage"] = (input) =>
    run(
      Effect.gen(function* () {
        const key = `fluxbots:${input.requestKey}`;
        // `queue` starts the turn on an idle thread and lines it up behind a running one, as
        // the Threads MCP's thread_forward does; a bot never interrupts the owner's work.
        const result = yield* (yield* ThreadManagement.ThreadManagementService).sendToThread({
          projectId: ProjectId.make(input.projectId),
          commandId: CommandId.make(`fluxbots:send-message:${stableUuid(`${key}:command`)}`),
          threadId: ThreadId.make(input.threadId),
          messageId: MessageId.make(stableUuid(`${key}:message`)),
          text: input.text,
          attachments: [],
          mode: "queue",
          createdBy: "agent",
          creationSource: "server",
        });
        return { messageId: result.message.id, runId: result.run.id, delivery: result.delivery };
      }),
      { signal: input.signal },
    );

  const listThreads: LinkThreadHost["listThreads"] = (projectId) =>
    run(
      Effect.gen(function* () {
        const snapshot = yield* (yield* ThreadManagement.ThreadManagementService).getShellSnapshot(
          projectId === null ? {} : { projectId: ProjectId.make(projectId) },
        );
        return yield* summariesOf(
          snapshot.threads.filter(
            (shell) =>
              shell.deletedAt === null &&
              shell.archivedAt === null &&
              shell.lineage.relationshipToParent !== "subagent",
          ),
        );
      }),
    );

  const searchThreads: LinkThreadHost["searchThreads"] = (query, limit) =>
    run(
      Effect.gen(function* () {
        const { matches } = yield* (yield* ThreadSearch.ThreadSearch).searchThreads({
          query,
          limit,
        });
        if (matches.length === 0) return [];
        const snapshot = yield* (yield* ThreadManagement.ThreadManagementService).getShellSnapshot({
          threadIds: matches.map((match) => match.threadId),
        });
        const live = snapshot.threads.filter(
          (shell) => shell.deletedAt === null && shell.archivedAt === null,
        );
        const summaries = new Map(
          (yield* summariesOf(live)).map((summary) => [summary.threadId, summary]),
        );
        return matches.flatMap((match) => {
          const summary = summaries.get(match.threadId);
          if (summary === undefined) return [];
          return [{ ...summary, source: match.source, snippet: match.snippet ?? null }];
        });
      }),
    );

  const startThread: LinkThreadHost["startThread"] = (input) =>
    run(
      Effect.gen(function* () {
        const projectId = ProjectId.make(input.projectId);
        const project = yield* (yield* ProjectService.ProjectService).getShell(projectId);
        if (Option.isNone(project)) return yield* failure("start_thread", "project not found");
        // The project's normal defaults, the same ones a thread started in the UI gets.
        const { settings } = resolveProjectSettings(
          yield* (yield* ServerSettings.ServerSettingsService).getSettings,
          projectId,
          project.value,
        );
        const modelSelection = settings.defaultModelSelection;
        if (modelSelection === null || modelSelection === undefined) {
          return yield* failure(
            "start_thread",
            "the project has no default model; set one in P3 first",
          );
        }
        if (input.signal.aborted) return yield* failure("start_thread", "cancelled");
        const key = `fluxbots:${input.requestKey}`;
        const result = yield* (yield* ThreadLaunch.ThreadLaunchService).launch({
          commandId: CommandId.make(`fluxbots:start-thread:${stableUuid(`${key}:command`)}`),
          threadId: ThreadId.make(stableUuid(`${key}:thread`)),
          projectId,
          title: input.title,
          modelSelection,
          runtimeMode: settings.defaultRuntimeMode,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId: MessageId.make(stableUuid(`${key}:message`)),
            text: input.text,
            attachments: [],
          },
          createdBy: "agent",
          creationSource: "server",
        });
        return { threadId: result.threadId, title: result.projection.thread.title };
      }),
      { signal: input.signal },
    );

  return {
    environmentId,
    listProjects,
    threadStatus,
    startThread,
    threadContact,
    readThread,
    sendMessage,
    listThreads,
    searchThreads,
  } satisfies LinkOrchestrationHost;
});

export const make = Effect.fn("FluxbotsLink.make")(function* (options: FluxbotsLinkOptions) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const fluxbots = yield* FluxbotsService.FluxbotsService;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

  const readSecret = (name: string) =>
    secrets.get(name).pipe(
      Effect.map(decodeText),
      Effect.catch((error) =>
        Effect.logWarning("FluxBots: could not read a stored secret; starting without it.", {
          detail: redactFluxbotsSecrets(error.message),
        }).pipe(Effect.as(null)),
      ),
    );

  const initialSettings = yield* settingsService.getSettings.pipe(
    Effect.map((settings) => settings.exowattFluxbotsLink),
    Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS.exowattFluxbotsLink),
  );
  const stateRef = yield* Ref.make<LinkState>({
    credential: yield* fluxbots.resolveCredential,
    linkId: yield* readSecret(FLUXBOTS_LINK_ID_SECRET),
    settings: initialSettings,
    client: null,
  });
  const linkThreads = parseLinkThreads(yield* readSecret(FLUXBOTS_LINK_THREADS_SECRET));
  const linkThreadsWrite = yield* Semaphore.make(1);
  /** `linkId\nthreadId` → why the ledger holding it could not be saved; empty once one is. */
  const unsavedLinkThreads = new Map<string, string>();
  const ledgerKey = (linkId: string, threadId: string) => `${linkId}\n${threadId}`;
  const accessOf = (
    botAccess: ExowattFluxbotsLinkSettings["botAccess"],
    botId: string,
  ): ExowattFluxbotsLinkAccess =>
    Object.hasOwn(botAccess, botId) ? (botAccess[botId] ?? "start") : "start";
  const host: LinkThreadHost = {
    ...options.host,
    accessFor: async (botId) =>
      accessOf((await runPromise(Ref.get(stateRef))).settings.botAccess, botId),
    // FluxBots audits every call too (`me.links.calls`); this is P3's own line, never a body.
    audit: (entry) => {
      runFork(Effect.logInfo("FluxBots link call", entry));
    },
    linkThreadStarter: async (linkId, threadId) => {
      const ledger = linkThreads.get(linkId);
      return ledger?.has(threadId) === true ? { botId: ledger.get(threadId) ?? null } : null;
    },
    linkThreadWarning: async (linkId, threadId) =>
      unsavedLinkThreads.get(ledgerKey(linkId, threadId)) ?? null,
    rememberLinkThread: (linkId, threadId, botId) => {
      const ledger = linkThreads.get(linkId) ?? new Map<string, string | null>();
      linkThreads.delete(linkId);
      linkThreads.set(linkId, ledger);
      ledger.delete(threadId);
      ledger.set(threadId, botId);
      for (const old of ledger.keys()) {
        if (ledger.size <= LINK_THREADS_KEPT) break;
        ledger.delete(old);
      }
      for (const old of linkThreads.keys()) {
        if (linkThreads.size <= LINK_LEDGERS_KEPT) break;
        linkThreads.delete(old);
      }
      // Snapshot inside the permit so the last write always holds the newest set. A failed
      // write keeps the thread in memory and tells the caller, so start_thread can say so.
      return runPromise(
        linkThreadsWrite.withPermits(1)(
          Effect.suspend(() =>
            secrets.set(FLUXBOTS_LINK_THREADS_SECRET, encodeLinkThreads(linkThreads)),
          ).pipe(
            Effect.as<string | null>(null),
            Effect.tap(() => Effect.sync(() => unsavedLinkThreads.clear())),
            Effect.catch((error) => {
              const reason = redactFluxbotsSecrets(error.message);
              unsavedLinkThreads.set(ledgerKey(linkId, threadId), reason);
              return Effect.logWarning("FluxBots: could not save the link's thread list.", {
                detail: reason,
              }).pipe(Effect.as<string | null>(reason));
            }),
          ),
        ),
      );
    },
  };
  const statusChanges = yield* PubSub.sliding<ExowattFluxbotsLinkStatus>(1);
  const mutex = yield* Semaphore.make(1);

  const credentialsOf = (state: LinkState) => state.credential;

  const toStatus = (state: LinkState): ExowattFluxbotsLinkStatus => {
    const credentials = credentialsOf(state);
    const base = {
      enabled: state.settings.enabled,
      baseUrl: credentials.baseUrl,
      tokenConfigured: credentials.token !== null,
      tokenSource: credentials.tokenSource,
      linkName: EXOWATT_FLUXBOTS_LINK_NAME,
      linkId: state.client?.linkId ?? state.linkId,
      ownerUserId: state.client?.ownerUserId ?? null,
      grants: state.client?.grants ?? [],
      botAccess: state.settings.botAccess,
    };
    if (!state.settings.enabled) return { ...base, state: "disabled", lastError: null };
    if (credentials.token === null) {
      return { ...base, state: "no_token", lastError: FLUXBOTS_NOT_CONFIGURED };
    }
    return {
      ...base,
      state: state.client?.state ?? "connecting",
      lastError: state.client?.lastError ?? null,
    };
  };

  const status = Ref.get(stateRef).pipe(Effect.map(toStatus));
  const credentials = Ref.get(stateRef).pipe(Effect.map(credentialsOf));
  const userAgent = `p3-code/${packageJson.version}`;
  const apiFor = (creds: FluxbotsCredential): FluxbotsApi | null =>
    creds.token === null
      ? null
      : createFluxbotsApi({
          baseUrl: creds.baseUrl,
          token: creds.token,
          userAgent,
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        });
  const api = credentials.pipe(Effect.map(apiFor));

  const publish = Effect.fn("FluxbotsLink.publish")(function* (
    update: (state: LinkState) => LinkState,
  ) {
    const next = yield* Ref.updateAndGet(stateRef, update);
    yield* PubSub.publish(statusChanges, toStatus(next));
    return next;
  });

  // The running client and the key (url + token) it was started with.
  let running: { readonly key: string; readonly handle: LinkClientHandle } | null = null;
  let generation = 0;

  const stopClient = () => {
    generation += 1;
    running?.handle.stop();
    running = null;
  };

  /** Bring the client in line with the state; `fresh` re-registers (the owner's say-so). */
  const reconcile = (state: LinkState, fresh: boolean) => {
    const creds = credentialsOf(state);
    const desired = state.settings.enabled && creds.token !== null;
    const key = `${creds.baseUrl}\n${creds.token ?? ""}`;
    if (!desired) {
      stopClient();
      return;
    }
    if (running !== null && running.key === key && !fresh) return;
    stopClient();
    const linkApi = apiFor(creds);
    if (linkApi === null) return;
    generation += 1;
    const own = generation;
    const handle = startLinkClient({
      api: linkApi,
      host,
      label: `P3 Code (${deviceName()})`,
      device: deviceName(),
      clientVersion: packageJson.version,
      linkId: state.linkId,
      fresh,
      ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
      onStatus: (client) => {
        // Checked under the mutex: a configure holding it may be replacing this client.
        runFork(
          mutex.withPermits(1)(
            Effect.suspend(() =>
              own !== generation
                ? Effect.void
                : publish((current) => ({ ...current, client })).pipe(Effect.asVoid),
            ),
          ),
        );
      },
      onLinkId: (linkId) =>
        runPromise(
          mutex.withPermits(1)(
            Effect.gen(function* () {
              if (own !== generation) return;
              yield* secrets.set(FLUXBOTS_LINK_ID_SECRET, new TextEncoder().encode(linkId)).pipe(
                Effect.mapError((error) => failure("link", error.message)),
                Effect.tapError((error) =>
                  Effect.logWarning("FluxBots: could not save the link id; retrying.", {
                    detail: error.reason,
                  }),
                ),
              );
              yield* publish((current) => ({ ...current, linkId }));
            }),
          ),
        ),
    });
    running = { key, handle };
  };

  /** Apply settings or token changes, then reconcile the client. Callers hold the mutex. */
  const transition = Effect.fn("FluxbotsLink.transition")(function* (
    update: (state: LinkState) => LinkState,
    fresh: boolean,
  ) {
    const before = yield* Ref.get(stateRef);
    const next = yield* publish((state) => {
      const updated = update(state);
      const beforeCreds = credentialsOf(before);
      const afterCreds = credentialsOf(updated);
      const restarts =
        fresh ||
        updated.settings.enabled !== before.settings.enabled ||
        beforeCreds.token !== afterCreds.token ||
        beforeCreds.baseUrl !== afterCreds.baseUrl;
      return restarts || !updated.settings.enabled ? { ...updated, client: null } : updated;
    });
    const beforeCreds = credentialsOf(before);
    const afterCreds = credentialsOf(next);
    const ownerSaidSo =
      fresh ||
      (next.settings.enabled && !before.settings.enabled) ||
      beforeCreds.token !== afterCreds.token ||
      beforeCreds.baseUrl !== afterCreds.baseUrl;
    reconcile(next, ownerSaidSo);
    return toStatus(next);
  });

  const configure: FluxbotsLink["Service"]["configure"] = Effect.fn("FluxbotsLink.configure")(
    function* (input) {
      const current = yield* Ref.get(stateRef);
      const settings: ExowattFluxbotsLinkSettings = { ...current.settings, enabled: input.enabled };
      if (settings.enabled !== current.settings.enabled) {
        yield* settingsService
          .updateSettings({ exowattFluxbotsLink: settings })
          .pipe(Effect.mapError((error) => failure("configure", error.message)));
      }
      // Switching on while a revoke, a takeover or a refused token stopped the link retries it.
      const stoppedForGood =
        current.client !== null &&
        ["revoked", "superseded", "token_rejected"].includes(current.client.state);
      return yield* transition(
        (state) => ({ ...state, settings }),
        input.enabled && stoppedForGood,
      );
    },
    // Read, persist and reconcile as one step, or a concurrent token change could be undone.
    mutex.withPermits(1),
  );

  const requireApi = (operation: string) =>
    api.pipe(
      Effect.filterOrFail(
        (client): client is FluxbotsApi => client !== null,
        () => failure(operation, FLUXBOTS_NOT_CONFIGURED),
      ),
    );

  const call = <A>(operation: string, run: (signal: AbortSignal) => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (error) => failure(operation, describeError(error)),
    });

  /** A result fetched for a client that a reconfigure has since replaced is not shown. */
  const staleResult = (operation: string) =>
    failure(operation, "The FluxBots link changed while this ran; try again.");

  const listBots: FluxbotsLink["Service"]["listBots"] = Effect.fn("FluxbotsLink.listBots")(
    function* () {
      const own = generation;
      const client = yield* requireApi("bots");
      const current = yield* status;
      const body = yield* call("bots", (signal) =>
        client.request("GET", ["v1", "bots"], { signal }),
      );
      if (own !== generation) return yield* staleResult("bots");
      const items =
        body !== null &&
        typeof body === "object" &&
        Array.isArray((body as { items?: unknown }).items)
          ? (body as { items: Array<unknown> }).items
          : [];
      const granted = new Set(current.grants.filter((g) => g.enabled).map((g) => g.botId));
      // Only the owner's own bots can be granted; a link with no owner yet shows none.
      const owner = current.ownerUserId;
      return {
        bots: items.flatMap((item) => {
          if (item === null || typeof item !== "object") return [];
          const bot = item as Record<string, unknown>;
          if (
            owner === null ||
            bot["ownerUserId"] !== owner ||
            typeof bot["id"] !== "string" ||
            typeof bot["handle"] !== "string" ||
            typeof bot["name"] !== "string"
          ) {
            return [];
          }
          return [
            {
              id: bot["id"],
              handle: bot["handle"],
              name: bot["name"],
              granted: granted.has(bot["id"]),
              access: accessOf(current.botAccess, bot["id"]),
            },
          ];
        }),
      };
    },
  );

  const setGrant: FluxbotsLink["Service"]["setGrant"] = Effect.fn("FluxbotsLink.setGrant")(
    function* (input) {
      const own = generation;
      const client = yield* requireApi("grant");
      const current = yield* status;
      if (current.linkId === null) {
        return yield* failure("grant", "The link is not registered yet; switch it on first.");
      }
      const path = ["v1", "me", "links", current.linkId, "grants", input.botId];
      yield* call("grant", (signal) =>
        input.granted
          ? client.request("PUT", path, { body: { enabled: true }, linkRoute: true, signal })
          : client.request("DELETE", path, { linkRoute: true, signal }),
      );
      // The mailbox announces the change too, but the caller should not have to wait for it.
      const body = yield* call("grant", (signal) =>
        client.request("GET", ["v1", "me", "links", current.linkId ?? "", "grants"], {
          linkRoute: true,
          signal,
        }),
      );
      const grants = readLinkGrants(
        body !== null && typeof body === "object" ? (body as { items?: unknown }).items : null,
      );
      return yield* mutex.withPermits(1)(
        Effect.gen(function* () {
          // Another client may have replaced the link (a new token or address) meanwhile.
          if (own !== generation || toStatus(yield* Ref.get(stateRef)).linkId !== current.linkId) {
            return yield* staleResult("grant");
          }
          const next = yield* publish((state) => ({
            ...state,
            client: state.client === null ? state.client : { ...state.client, grants },
          }));
          return { ...toStatus(next), grants };
        }),
      );
    },
  );

  const setAccess: FluxbotsLink["Service"]["setAccess"] = Effect.fn("FluxbotsLink.setAccess")(
    function* (input) {
      const current = yield* Ref.get(stateRef);
      if (accessOf(current.settings.botAccess, input.botId) === input.access) {
        return toStatus(current);
      }
      const settings: ExowattFluxbotsLinkSettings = {
        ...current.settings,
        botAccess: { ...current.settings.botAccess, [input.botId]: input.access },
      };
      yield* settingsService
        .updateSettings({ exowattFluxbotsLink: settings })
        .pipe(Effect.mapError((error) => failure("access", error.message)));
      return toStatus(yield* publish((state) => ({ ...state, settings })));
    },
    // Serialised with configure and the settings follower, so neither undoes the other.
    mutex.withPermits(1),
  );

  const start: FluxbotsLink["Service"]["start"] = Effect.fn("FluxbotsLink.start")(function* () {
    const changes = yield* settingsService.subscribeChanges;
    const credential = yield* fluxbots.subscribeCredential;
    yield* Effect.addFinalizer(() => Effect.sync(stopClient));
    yield* mutex.withPermits(1)(
      Effect.gen(function* () {
        // The credential read when the subscription opened: nothing saved since is missed.
        yield* Ref.update(stateRef, (state) => ({ ...state, credential: credential.latest }));
        reconcile(yield* Ref.get(stateRef), false);
      }),
    );
    // A token saved, replaced or cleared in Settings › FluxBots restarts or stops the link.
    yield* Effect.forkScoped(
      Stream.runForEach(credential.changes, (next) =>
        mutex.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* Ref.get(stateRef);
            if (
              next.token === current.credential.token &&
              next.baseUrl === current.credential.baseUrl &&
              next.tokenSource === current.credential.tokenSource
            ) {
              return;
            }
            yield* transition((state) => ({ ...state, credential: next }), false);
          }),
        ),
      ),
    );
    yield* Effect.forkScoped(
      Stream.runForEach(changes, (settings) =>
        mutex.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* Ref.get(stateRef);
            const next = settings.exowattFluxbotsLink;
            if (next.enabled === current.settings.enabled) {
              // An access change applies to the next call; the link keeps running.
              if (next.botAccess !== current.settings.botAccess) {
                yield* publish((state) => ({ ...state, settings: next }));
              }
              return;
            }
            yield* transition((state) => ({ ...state, settings: next }), false);
          }),
        ),
      ),
    );
  });

  return FluxbotsLink.of({
    status,
    subscribeStatus: subscribeBeforeSnapshot(statusChanges, status, mutex),
    configure,
    listBots,
    setGrant,
    setAccess,
    start,
  });
});

const layer = Layer.effect(
  FluxbotsLink,
  Effect.flatMap(makeLiveHost, (host) => make({ host })),
);

/** The service plus its settings follower, for the server's runtime layer. */
export const layerStarted = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* (yield* FluxbotsLink).start();
  }),
).pipe(Layer.provideMerge(layer));
