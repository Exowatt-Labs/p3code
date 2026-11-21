/**
 * FluxbotsService - the one FluxBots token (secret store, `P3_FLUXBOTS_TOKEN` override) and
 * address per server, plus one request per `exowatt.fluxbots.*` RPC. The token never reaches a
 * status, error or log; `FluxbotsLink` follows it through `subscribeCredential`.
 *
 * @module FluxbotsService
 */
import {
  type ExowattFluxbotsAttention,
  type ExowattFluxbotsBot,
  type ExowattFluxbotsConfigureInput,
  ExowattFluxbotsError,
  type ExowattFluxbotsReadThreadInput,
  type ExowattFluxbotsRunStatus,
  type ExowattFluxbotsSendMessageInput,
  type ExowattFluxbotsSendMessageResult,
  type ExowattFluxbotsStartChatInput,
  type ExowattFluxbotsStartChatResult,
  type ExowattFluxbotsStatus,
  type ExowattFluxbotsTestResult,
  type ExowattFluxbotsThreadList,
  type ExowattFluxbotsThreadMessages,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  subscribeBeforeSnapshot,
  type SnapshotSubscription,
} from "../utils/subscribeBeforeSnapshot.ts";
import {
  decodeCreatedId,
  decodeFluxbotsStoredConfig,
  decodeRunStatus,
  decodeSentRunId,
  encodeFluxbotsStoredConfig,
  FLUXBOTS_CONFIG_SECRET,
  FLUXBOTS_NOT_CONFIGURED,
  FLUXBOTS_TOKEN_ENV,
  type FluxbotsCredential,
  type FluxbotsStoredConfig,
  fluxbotsHttpFailure,
  fluxbotsNetworkFailure,
  projectAttention,
  projectBots,
  projectThreadMessages,
  projectThreads,
  redactFluxbotsSecrets,
  resolveFluxbotsCredential,
} from "./FluxbotsConfig.ts";
import * as FluxbotsHttp from "./FluxbotsHttp.ts";

type Result<A> = Effect.Effect<A, ExowattFluxbotsError>;

export class FluxbotsService extends Context.Service<
  FluxbotsService,
  {
    readonly status: Effect.Effect<ExowattFluxbotsStatus>;
    /**
     * Token included; for server-side FluxBots clients only (the local link, feads fb-anv, reuses
     * it so a person connects FluxBots once).
     */
    readonly resolveCredential: Effect.Effect<FluxbotsCredential>;
    /**
     * The credential now, then again after every save or clear (token included; server-side
     * only). Subscribed before the snapshot is read, so no change between the two is lost.
     */
    readonly subscribeCredential: Effect.Effect<
      SnapshotSubscription<FluxbotsCredential>,
      never,
      Scope.Scope
    >;
    readonly configure: (input: ExowattFluxbotsConfigureInput) => Result<ExowattFluxbotsStatus>;
    readonly test: () => Result<ExowattFluxbotsTestResult>;
    readonly listBots: () => Result<ReadonlyArray<ExowattFluxbotsBot>>;
    readonly attention: () => Result<ExowattFluxbotsAttention>;
    readonly listThreads: (botId: string) => Result<ExowattFluxbotsThreadList>;
    readonly readThread: (
      input: ExowattFluxbotsReadThreadInput,
    ) => Result<ExowattFluxbotsThreadMessages>;
    readonly startChat: (
      input: ExowattFluxbotsStartChatInput,
    ) => Result<ExowattFluxbotsStartChatResult>;
    readonly sendMessage: (
      input: ExowattFluxbotsSendMessageInput,
    ) => Result<ExowattFluxbotsSendMessageResult>;
    readonly runStatus: (runId: string) => Result<ExowattFluxbotsRunStatus>;
  }
>()("t3/fluxbots/FluxbotsService") {}

export interface FluxbotsServiceOptions {
  /** Defaults to the host environment; tests pass their own. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

interface FluxbotsState {
  readonly stored: FluxbotsStoredConfig;
  readonly lastError: string | null;
}

const THREAD_PAGE = 20;
const MESSAGE_PAGE = 30;

const make = Effect.fn("FluxbotsService.make")(function* (options: FluxbotsServiceOptions = {}) {
  const env = options.env ?? (yield* HostProcess.Environment);
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const http = yield* FluxbotsHttp.FluxbotsHttpClient;

  const initialStored = yield* secrets.get(FLUXBOTS_CONFIG_SECRET).pipe(
    Effect.map(
      Option.match({
        onNone: (): FluxbotsStoredConfig => ({}),
        onSome: (bytes) =>
          Option.getOrElse(
            decodeFluxbotsStoredConfig(new TextDecoder().decode(bytes)),
            (): FluxbotsStoredConfig => ({}),
          ),
      }),
    ),
    Effect.catch((error) =>
      Effect.logWarning("fluxbots: could not read the stored configuration; starting empty.", {
        detail: redactFluxbotsSecrets(error.message),
      }).pipe(Effect.as<FluxbotsStoredConfig>({})),
    ),
  );
  const stateRef = yield* Ref.make<FluxbotsState>({ stored: initialStored, lastError: null });

  const resolveCredential = Ref.get(stateRef).pipe(
    Effect.map((state) => resolveFluxbotsCredential(state.stored, env)),
  );

  const toStatus = (state: FluxbotsState): ExowattFluxbotsStatus => {
    const credential = resolveFluxbotsCredential(state.stored, env);
    return {
      configured: credential.token !== null,
      tokenSource: credential.tokenSource,
      baseUrl: credential.baseUrl,
      lightspeedUrl: credential.lightspeedUrl,
      lastError: state.lastError,
    };
  };
  const status = Ref.get(stateRef).pipe(Effect.map(toStatus));

  /** One request: decodes a 2xx with `project`, maps everything else to a typed error. */
  const fetchJson = Effect.fn("FluxbotsService.request")(function* <A>(
    operation: string,
    request: { readonly method: "GET" | "POST"; readonly path: string; readonly body?: unknown },
    project: (json: unknown) => A | null,
  ) {
    const credential = yield* resolveCredential;
    if (credential.token === null) {
      return yield* new ExowattFluxbotsError({ operation, reason: FLUXBOTS_NOT_CONFIGURED });
    }
    const response = yield* http
      .request({
        method: request.method,
        url: `${credential.baseUrl}${request.path}`,
        token: credential.token,
        ...(request.body === undefined ? {} : { body: request.body }),
      })
      .pipe(
        Effect.mapError((error) => fluxbotsNetworkFailure(operation, error.reason, error.detail)),
      );
    if (response.status < 200 || response.status >= 300) {
      return yield* fluxbotsHttpFailure(operation, response.status, response.json);
    }
    const projected = project(response.json);
    if (projected === null) {
      return yield* new ExowattFluxbotsError({
        operation,
        reason: "FluxBots answered in a shape P3 does not understand.",
        httpStatus: response.status,
      });
    }
    return projected;
  });

  const call = <A>(
    operation: string,
    input: { readonly method: "GET" | "POST"; readonly path: string; readonly body?: unknown },
    project: (json: unknown) => A | null,
  ): Result<A> =>
    fetchJson(operation, input, project).pipe(
      Effect.tapError((error) =>
        // A missing token is the status' `configured`, not a failure to report again.
        error.reason === FLUXBOTS_NOT_CONFIGURED
          ? Effect.void
          : Ref.update(stateRef, (state) => ({ ...state, lastError: error.reason })),
      ),
      Effect.tap(() => Ref.update(stateRef, (state) => ({ ...state, lastError: null }))),
    );

  // Concurrent saves from several clients must persist and publish in the same order.
  const configureLock = yield* Semaphore.make(1);
  const credentialChanges = yield* PubSub.sliding<FluxbotsCredential>(1);
  const subscribeCredential = subscribeBeforeSnapshot(
    credentialChanges,
    resolveCredential,
    configureLock,
  );
  const configure: FluxbotsService["Service"]["configure"] = (input) =>
    configureLock.withPermits(1)(configureUnlocked(input));
  const configureUnlocked = Effect.fn("FluxbotsService.configure")(function* (
    input: Parameters<FluxbotsService["Service"]["configure"]>[0],
  ) {
    const current = yield* Ref.get(stateRef);
    if (resolveFluxbotsCredential(current.stored, env).tokenSource === "environment") {
      return yield* new ExowattFluxbotsError({
        operation: "configure",
        reason: `${FLUXBOTS_TOKEN_ENV} is set on the server; unset it to manage the token here.`,
      });
    }
    const token = input.token?.trim() ?? null;
    if (input.token !== null && !token) {
      return yield* new ExowattFluxbotsError({
        operation: "configure",
        reason: "The token is empty.",
      });
    }
    const { token: _dropped, ...rest } = current.stored;
    const stored: FluxbotsStoredConfig = token === null ? rest : { ...rest, token };
    const write =
      Object.keys(stored).length === 0
        ? secrets.remove(FLUXBOTS_CONFIG_SECRET)
        : secrets.set(
            FLUXBOTS_CONFIG_SECRET,
            new TextEncoder().encode(encodeFluxbotsStoredConfig(stored)),
          );
    yield* write.pipe(
      Effect.mapError(
        (error) =>
          new ExowattFluxbotsError({
            operation: "configure",
            reason: redactFluxbotsSecrets(error.message),
          }),
      ),
    );
    const next = yield* Ref.updateAndGet(stateRef, () => ({ stored, lastError: null }));
    yield* PubSub.publish(credentialChanges, resolveFluxbotsCredential(next.stored, env));
    return toStatus(next);
  });

  const listBots = () =>
    call("listBots", { method: "GET", path: "/v1/bots" }, (json) => projectBots(json));

  const test: FluxbotsService["Service"]["test"] = () =>
    resolveCredential.pipe(
      Effect.flatMap((credential) =>
        credential.token === null
          ? Effect.succeed<ExowattFluxbotsTestResult>({
              ok: false,
              botCount: null,
              error: FLUXBOTS_NOT_CONFIGURED,
            })
          : listBots().pipe(
              Effect.map((bots): ExowattFluxbotsTestResult => ({
                ok: true,
                botCount: bots.length,
                error: null,
              })),
              Effect.catch((error) =>
                Effect.succeed<ExowattFluxbotsTestResult>({
                  ok: false,
                  botCount: null,
                  error: error.reason,
                }),
              ),
            ),
      ),
    );

  const attention = () =>
    call("attention", { method: "GET", path: "/v1/me/attention" }, (json) => ({
      items: projectAttention(json),
    }));

  const listThreads = (botId: string) =>
    call(
      "listThreads",
      { method: "GET", path: `/v1/bots/${encodeURIComponent(botId)}/threads?limit=${THREAD_PAGE}` },
      (json) => ({ items: projectThreads(json) }),
    );

  const readThread = (input: ExowattFluxbotsReadThreadInput) =>
    call(
      "readThread",
      {
        method: "GET",
        path: `/v1/threads/${encodeURIComponent(input.threadId)}/messages?limit=${MESSAGE_PAGE}${
          input.before === undefined ? "" : `&before=${input.before}`
        }`,
      },
      projectThreadMessages,
    );

  const postMessage = (operation: string, threadId: string, text: string) =>
    call(
      operation,
      {
        method: "POST",
        path: `/v1/threads/${encodeURIComponent(threadId)}/messages`,
        body: { content: text },
      },
      decodeSentRunId,
    );

  const requireText = (operation: string, text: string) =>
    text.trim().length === 0
      ? Effect.fail(new ExowattFluxbotsError({ operation, reason: "The message is empty." }))
      : Effect.succeed(text.trim());

  const startChat: FluxbotsService["Service"]["startChat"] = Effect.fn("FluxbotsService.startChat")(
    function* (input) {
      const text = yield* requireText("startChat", input.text);
      const threadId = yield* call(
        "startChat",
        {
          method: "POST",
          path: "/v1/threads",
          body: { participants: [{ kind: "bot", subject: input.botId }] },
        },
        decodeCreatedId,
      );
      const runId = yield* postMessage("startChat", threadId, text).pipe(
        Effect.mapError(
          (error) =>
            new ExowattFluxbotsError({
              operation: error.operation,
              reason: error.reason,
              ...(error.httpStatus === undefined ? {} : { httpStatus: error.httpStatus }),
              threadId,
            }),
        ),
      );
      return { threadId, runId };
    },
  );

  const sendMessage: FluxbotsService["Service"]["sendMessage"] = Effect.fn(
    "FluxbotsService.sendMessage",
  )(function* (input) {
    const text = yield* requireText("sendMessage", input.text);
    return { runId: yield* postMessage("sendMessage", input.threadId, text) };
  });

  const runStatus = (runId: string) =>
    call("runStatus", { method: "GET", path: `/v1/runs/${encodeURIComponent(runId)}` }, (json) => {
      const value = decodeRunStatus(json);
      return value === null ? null : { runId, status: value };
    }).pipe(
      // A failed read (token rejected, run gone, service down) settles the poll instead of retrying forever.
      Effect.catch((error) =>
        Effect.succeed<ExowattFluxbotsRunStatus>({
          runId,
          status: "unavailable",
          reason: error.reason,
        }),
      ),
    );

  return FluxbotsService.of({
    status,
    resolveCredential,
    subscribeCredential,
    configure,
    test,
    listBots,
    attention,
    listThreads,
    readThread,
    startChat,
    sendMessage,
    runStatus,
  });
});

export const layer = (options?: FluxbotsServiceOptions) =>
  Layer.effect(FluxbotsService, make(options ?? {}));
