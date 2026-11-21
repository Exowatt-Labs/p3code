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
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_SERVER_SETTINGS,
  EXOWATT_FLUXBOTS_LINK_NAME,
  ExowattFluxbotsError,
  type ExowattFluxbotsLinkBotsResult,
  type ExowattFluxbotsLinkConfigureInput,
  type ExowattFluxbotsLinkSettings,
  type ExowattFluxbotsLinkStatus,
  type ExowattFluxbotsSetGrantInput,
  MessageId,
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
import { threadsThreadState } from "../mcp/toolkits/threads/threadState.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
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
import type { LinkThreadHost } from "./FluxbotsLinkTools.ts";
import * as FluxbotsService from "./FluxbotsService.ts";

/** The registered link id survives restarts so a revoke made while P3 was down holds. */
const FLUXBOTS_LINK_ID_SECRET = "exowatt-fluxbots-link-id";
/** `{ [linkId]: threadIds }`, newest last: a link's bots read only threads that link started. */
const FLUXBOTS_LINK_THREADS_SECRET = "exowatt-fluxbots-link-threads";
const LINK_THREADS_KEPT = 1_000;
const LINK_LEDGERS_KEPT = 8;

type LinkOrchestrationHost = Omit<
  LinkThreadHost,
  "isLinkThread" | "rememberLinkThread" | "linkThreadWarning"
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

const parseLinkThreads = (text: string | null): Map<string, Set<string>> => {
  const ledgers = new Map<string, Set<string>>();
  if (text === null) return ledgers;
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return ledgers;
    for (const [linkId, ids] of Object.entries(value)) {
      if (!Array.isArray(ids)) continue;
      ledgers.set(linkId, new Set(ids.filter((id): id is string => typeof id === "string")));
    }
  } catch {
    return ledgers;
  }
  return ledgers;
};

const encodeLinkThreads = (ledgers: ReadonlyMap<string, ReadonlySet<string>>) =>
  new TextEncoder().encode(
    JSON.stringify(Object.fromEntries([...ledgers].map(([linkId, ids]) => [linkId, [...ids]]))),
  );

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

  const threadStatus: LinkThreadHost["threadStatus"] = (threadId) =>
    run(
      Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const shell = yield* threads.getThreadShell(ThreadId.make(threadId));
        if (shell === null || shell.deletedAt !== null) return null;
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
        return {
          threadId: shell.id,
          title: shell.title,
          projectId: shell.projectId,
          projectTitle: Option.isSome(project) ? project.value.title : null,
          state: threadsThreadState(shell),
          settled: shell.settledOverride === "settled" || shell.settledAt !== null,
          createdAt: DateTime.formatIso(shell.createdAt),
          createdBy: shell.createdBy,
          creationSource: shell.creationSource,
          lastAssistantMessage: last?.text ?? null,
        };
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
  const host: LinkThreadHost = {
    ...options.host,
    isLinkThread: async (linkId, threadId) => linkThreads.get(linkId)?.has(threadId) === true,
    linkThreadWarning: async (linkId, threadId) =>
      unsavedLinkThreads.get(ledgerKey(linkId, threadId)) ?? null,
    rememberLinkThread: (linkId, threadId) => {
      const ledger = linkThreads.get(linkId) ?? new Set<string>();
      linkThreads.delete(linkId);
      linkThreads.set(linkId, ledger);
      ledger.add(threadId);
      for (const old of ledger) {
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
      const settings: ExowattFluxbotsLinkSettings = { enabled: input.enabled };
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
            if (next.enabled === current.settings.enabled) return;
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
