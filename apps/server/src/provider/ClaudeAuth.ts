import {
  ProviderSetupError,
  type ClaudeSettings,
  type ProviderAuthState,
  type ProviderAuthVerification,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";

import { makeClaudeEnvironment } from "./Drivers/ClaudeHome.ts";

const LOGIN_TIMEOUT_MS = 10 * 60_000;
const LINK_TIMEOUT_MS = 20_000;
const CODE_TIMEOUT_MS = 90_000;
const MAX_OUTPUT_CHARS = 64 * 1024;
const CODE_FIELD = "code";

const NO_LINK_MESSAGE =
  "Claude did not show a sign-in link. Update Claude Code, or run `claude auth login` in a terminal.";
const STOPPED_MESSAGE = "Claude sign-in stopped before it finished. Start sign-in again.";
const CODE_REJECTED_MESSAGE =
  "Claude did not accept that code. Start sign-in again and paste the newest code.";
const WAITING_MESSAGE = "Sign in on the Claude page, then paste the code it shows you.";

/** The link `claude auth login` prints for signing in from another device (paste-a-code flow). */
export function parseClaudeLoginUrl(output: string): string | undefined {
  // Strips ANSI styling the CLI may add.
  const text = output.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, "");
  const candidate =
    /visit:\s*(https:\/\/\S+)/iu.exec(text)?.[1] ??
    /(https:\/\/\S*\/oauth\/authorize\S*)/iu.exec(text)?.[1];
  const url = candidate === undefined ? null : URL.parse(candidate);
  return url?.protocol === "https:" ? url.href : undefined;
}

interface LoginFlow {
  readonly id: string;
  readonly ownerSessionId: string;
  readonly expiresAtMillis: number;
  readonly scope: Scope.Closeable;
  readonly done: Deferred.Deferred<void>;
  readonly sendCode: (code: string) => Effect.Effect<void>;
  codeSent: boolean;
  monitor: Fiber.Fiber<void> | undefined;
}

interface AuthSnapshot {
  readonly ownerSessionId: string | null;
  readonly state: ProviderAuthState;
}

const visibleState = (snapshot: AuthSnapshot, ownerSessionId: string): ProviderAuthState => {
  if (snapshot.ownerSessionId === null || snapshot.ownerSessionId === ownerSessionId) {
    return snapshot.state;
  }
  const busy = ["starting", "waiting", "verifying"].includes(snapshot.state.phase);
  return {
    ...snapshot.state,
    flowId: null,
    authorizationUrl: null,
    interaction: null,
    expiresAt: null,
    ...(busy ? { message: "Claude sign-in is in progress in another window." } : {}),
  };
};

export interface ClaudeAuthOptions {
  readonly instanceId: ProviderInstanceId;
  readonly settings: Pick<ClaudeSettings, "binaryPath" | "homePath">;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string;
  /** Runs the sign-in check and records its result on the provider snapshot. */
  readonly verify: Effect.Effect<Omit<ProviderAuthVerification, "instanceId">>;
}

/**
 * Sign-in through `claude auth login`. Its browser launch is switched off: the client opens the
 * link it prints, which ends on a page with a code, so sign-in works when the server is remote.
 */
export const makeClaudeAuth = Effect.fn("makeClaudeAuth")(function* (
  options: ClaudeAuthOptions,
): Effect.fn.Return<
  ProviderAuthController,
  never,
  ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Path.Path | Scope.Scope
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const instanceScope = yield* Scope.Scope;
  const lock = yield* Semaphore.make(1);
  const emptyState: ProviderAuthState = {
    instanceId: options.instanceId,
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
  };
  const snapshot = yield* SubscriptionRef.make<AuthSnapshot>({
    ownerSessionId: null,
    state: emptyState,
  });
  let activeFlow: LoginFlow | undefined;

  const setupError = (operation: string, detail: string) =>
    new ProviderSetupError({ instanceId: options.instanceId, operation, detail });
  const publish = (flow: LoginFlow, state: ProviderAuthState) =>
    SubscriptionRef.set(snapshot, { ownerSessionId: flow.ownerSessionId, state });
  const currentState = (ownerSessionId: string) =>
    SubscriptionRef.get(snapshot).pipe(Effect.map((value) => visibleState(value, ownerSessionId)));

  /** Ends `flow` once: stops the CLI and publishes the final state. */
  const settle = (flow: LoginFlow, phase: "succeeded" | "failed" | "cancelled", message: string) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          if (activeFlow !== flow) return false;
          activeFlow = undefined;
          const state = (yield* SubscriptionRef.get(snapshot)).state;
          yield* publish(flow, {
            ...state,
            phase,
            authorizationUrl: null,
            expiresAt: null,
            interaction: null,
            message,
          });
          return true;
        }),
      )
      .pipe(
        Effect.tap((settled) =>
          settled
            ? Scope.close(flow.scope, Exit.void).pipe(
                Effect.andThen(Deferred.succeed(flow.done, undefined)),
              )
            : Effect.void,
        ),
      );

  const watchExit = Effect.fn("ClaudeAuth.watchExit")(function* (
    flow: LoginFlow,
    exitCode: ChildProcessSpawner.ChildProcessHandle["exitCode"],
  ) {
    const exit = yield* exitCode.pipe(Effect.timeoutOption(LOGIN_TIMEOUT_MS), Effect.exit);
    if (Exit.isFailure(exit) || Option.isNone(exit.value)) {
      yield* settle(
        flow,
        "failed",
        Exit.isSuccess(exit) ? "Claude sign-in expired. Start sign-in again." : STOPPED_MESSAGE,
      );
      return;
    }
    if (Number(exit.value.value) !== 0) {
      yield* settle(flow, "failed", flow.codeSent ? CODE_REJECTED_MESSAGE : STOPPED_MESSAGE);
      return;
    }
    const stillActive = yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if (activeFlow !== flow) return false;
        const state = (yield* SubscriptionRef.get(snapshot)).state;
        yield* publish(flow, {
          ...state,
          phase: "verifying",
          authorizationUrl: null,
          interaction: null,
          message: "Checking your Claude sign-in…",
        });
        return true;
      }),
    );
    if (!stillActive) return;
    const check = yield* options.verify;
    yield* check.status === "authenticated"
      ? settle(flow, "succeeded", "Signed in to Claude.")
      : settle(flow, "failed", check.message);
  });

  const spawnLogin = Effect.fn("ClaudeAuth.spawnLogin")(function* (flowScope: Scope.Scope) {
    const platform = yield* HostProcess.Platform;
    const environment = {
      ...(yield* makeClaudeEnvironment(options.settings, options.environment).pipe(
        Effect.provideService(Path.Path, path),
      )),
      // Claude runs $BROWSER with its localhost link; `true` keeps it from opening a tab on the host.
      ...(platform === "win32" ? {} : { BROWSER: "true" }),
    };
    const binaryPath = options.settings.binaryPath || "claude";
    const spawnCommand = yield* resolveSpawnCommand(binaryPath, ["auth", "login"], {
      env: environment,
    });
    return yield* spawner
      .spawn(
        ChildProcess.make(spawnCommand.command, spawnCommand.args, {
          env: environment,
          cwd: options.cwd,
          shell: spawnCommand.shell,
          forceKillAfter: "1 second",
        }),
      )
      .pipe(Scope.provide(flowScope));
  });

  const start = (ownerSessionId: string) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          if (activeFlow !== undefined) {
            if (activeFlow.ownerSessionId === ownerSessionId) return { reuse: true as const };
            return yield* setupError(
              "start",
              "Claude sign-in is already in progress in another window.",
            );
          }
          const flowScope = yield* Scope.make();
          const handle = yield* spawnLogin(flowScope).pipe(
            Effect.mapError(() =>
              setupError("start", "Claude Code could not be started. Check that it is installed."),
            ),
            Effect.tapError(() => Scope.close(flowScope, Exit.void)),
          );
          const link = yield* Deferred.make<string>();
          let output = "";
          const read = (stream: Stream.Stream<Uint8Array, unknown>) =>
            stream.pipe(
              Stream.decodeText(),
              Stream.runForEach((chunk) =>
                Effect.suspend(() => {
                  if (output.length < MAX_OUTPUT_CHARS) output += chunk;
                  const url = parseClaudeLoginUrl(output);
                  return url === undefined ? Effect.void : Deferred.succeed(link, url);
                }),
              ),
              Effect.ignore,
            );
          yield* read(handle.stdout).pipe(Effect.forkIn(flowScope));
          yield* read(handle.stderr).pipe(Effect.forkIn(flowScope));
          const expiresAtMillis = (yield* Clock.currentTimeMillis) + LOGIN_TIMEOUT_MS;
          const flow: LoginFlow = {
            id: yield* random.uuidV4(),
            ownerSessionId,
            expiresAtMillis,
            scope: flowScope,
            done: yield* Deferred.make<void>(),
            sendCode: (code) =>
              Stream.run(Stream.encodeText(Stream.make(`${code}\n`)), handle.stdin).pipe(
                Effect.ignore,
              ),
            codeSent: false,
            monitor: undefined,
          };
          activeFlow = flow;
          yield* publish(flow, {
            ...emptyState,
            phase: "starting",
            flowId: flow.id,
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMillis)),
            message: "Starting Claude sign-in…",
          });
          flow.monitor = yield* watchExit(flow, handle.exitCode).pipe(Effect.forkIn(instanceScope));
          return { reuse: false as const, flow, link };
        }),
      )
      .pipe(
        Effect.flatMap((started) =>
          Effect.gen(function* () {
            if (started.reuse) return yield* currentState(ownerSessionId);
            const { flow, link } = started;
            const url = yield* Effect.raceFirst(
              Deferred.await(link).pipe(Effect.asSome),
              Deferred.await(flow.done).pipe(Effect.as(Option.none<string>())),
            ).pipe(Effect.timeoutOption(LINK_TIMEOUT_MS), Effect.map(Option.flatten));
            if (Option.isNone(url)) {
              yield* settle(flow, "failed", NO_LINK_MESSAGE);
              return yield* currentState(ownerSessionId);
            }
            yield* lock.withPermits(1)(
              Effect.gen(function* () {
                if (activeFlow !== flow) return;
                const state = (yield* SubscriptionRef.get(snapshot)).state;
                yield* publish(flow, {
                  ...state,
                  phase: "waiting",
                  authorizationUrl: url.value,
                  message: WAITING_MESSAGE,
                  interaction: {
                    type: "credentials",
                    id: flow.id,
                    fields: [
                      { name: CODE_FIELD, label: "Code from the Claude page", secret: false },
                    ],
                  },
                });
              }),
            );
            return yield* currentState(ownerSessionId);
          }),
        ),
      );

  const requireFlow = Effect.fn("ClaudeAuth.requireFlow")(function* (
    ownerSessionId: string,
    flowId: string,
    operation: string,
  ) {
    const flow = activeFlow;
    if (!flow || flow.id !== flowId || flow.ownerSessionId !== ownerSessionId) {
      return yield* setupError(operation, "This sign-in is no longer active in this window.");
    }
    return flow;
  });

  const controller: ProviderAuthController = {
    start: (ownerSessionId) => start(ownerSessionId),
    respond: Effect.fn("ClaudeAuth.respond")(function* (ownerSessionId, input) {
      const flow = yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const flow = yield* requireFlow(ownerSessionId, input.flowId, "respond");
          const code =
            input.response.type === "credentials"
              ? input.response.values[CODE_FIELD]?.replace(/\s+/gu, "")
              : undefined;
          if (!code) {
            return yield* setupError("respond", "Paste the code from the Claude sign-in page.");
          }
          if (flow.codeSent) {
            return yield* setupError("respond", "The code was already sent. Wait for Claude.");
          }
          const state = (yield* SubscriptionRef.get(snapshot)).state;
          if (state.phase !== "waiting") {
            return yield* setupError("respond", "Wait for the Claude sign-in link first.");
          }
          flow.codeSent = true;
          yield* flow.sendCode(code);
          yield* publish(flow, {
            ...state,
            phase: "verifying",
            authorizationUrl: null,
            interaction: null,
            message: "Checking the code with Claude…",
          });
          return flow;
        }),
      );
      yield* Deferred.await(flow.done).pipe(Effect.timeoutOption(CODE_TIMEOUT_MS));
      return yield* currentState(ownerSessionId);
    }),
    complete: (_ownerSessionId, _input) =>
      Effect.fail(setupError("complete", "Paste the code shown on the Claude page instead.")),
    cancel: Effect.fn("ClaudeAuth.cancel")(function* (ownerSessionId, flowId) {
      const flow = yield* lock.withPermits(1)(requireFlow(ownerSessionId, flowId, "cancel"));
      if (flow.monitor) yield* Fiber.interrupt(flow.monitor);
      yield* settle(flow, "cancelled", "Claude sign-in was cancelled.");
      return yield* currentState(ownerSessionId);
    }),
    logout: () =>
      Effect.fail(
        setupError(
          "logout",
          "Sign out of Claude by running `claude auth logout` on this computer.",
        ),
      ),
    subscribe: (ownerSessionId) =>
      SubscriptionRef.changes(snapshot).pipe(
        Stream.map((value) => ({
          ...visibleState(value, ownerSessionId),
          credentialOwner: "provider" as const,
        })),
      ),
    verify: options.verify.pipe(
      Effect.map((result) => ({ instanceId: options.instanceId, ...result })),
    ),
  };

  yield* Effect.addFinalizer(() =>
    Effect.suspend(() => {
      const flow = activeFlow;
      activeFlow = undefined;
      return flow === undefined
        ? Effect.void
        : Effect.gen(function* () {
            if (flow.monitor) yield* Fiber.interrupt(flow.monitor);
            yield* Scope.close(flow.scope, Exit.void);
            yield* Deferred.succeed(flow.done, undefined);
          });
    }),
  );

  return controller;
});
