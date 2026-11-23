// @effect-diagnostics nodeBuiltinImport:off - hostname and a random device id for org sign-in.
/**
 * OrgSignIn - "Sign in with <organization>" against the policy's `organization.connectUrl`, else
 * the build's `BUILT_IN_ORG_SIGN_IN`. Without a server it only reports `unavailable` and reads,
 * writes and fetches nothing. The state machine is `OrgSignInController`.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import {
  OrgSignInError,
  type OrgSignInStartInput,
  type OrgSignInStatus,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ExowattHarnessConfig from "../exowattHarnessConfig.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as OrgPolicy from "../policy/OrgPolicy.ts";
import { phiUpdateScript } from "../provider/Drivers/PhiDriver.ts";
import * as HarnessLaunchEnvironment from "../provider/HarnessLaunchEnvironment.ts";
import { PHI_DISTRIBUTION } from "../provider/phi/PhiRpc.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  type SnapshotSubscription,
  subscribeBeforeSnapshotWithoutMutex,
} from "../utils/subscribeBeforeSnapshot.ts";
import {
  BUILT_IN_ORG_SIGN_IN,
  ORG_SIGN_IN_SECRET,
  OrgSignInController,
  orgDefaultModelPatch,
  resolveOrgSignInServer,
} from "./OrgSignInController.ts";
import { OrgSignInEnvironment } from "./OrgSignInEnvironment.ts";
import { makeNodeRun } from "./orgSignInMachine.ts";

export class OrgSignIn extends Context.Service<
  OrgSignIn,
  {
    readonly status: Effect.Effect<OrgSignInStatus>;
    readonly subscribeStatus: Effect.Effect<
      SnapshotSubscription<OrgSignInStatus>,
      never,
      Scope.Scope
    >;
    readonly start: (input: OrgSignInStartInput) => Effect.Effect<OrgSignInStatus, OrgSignInError>;
    readonly cancel: () => Effect.Effect<OrgSignInStatus, OrgSignInError>;
    readonly refresh: () => Effect.Effect<OrgSignInStatus, OrgSignInError>;
    readonly signOut: () => Effect.Effect<OrgSignInStatus, OrgSignInError>;
  }
>()("t3/orgSignIn/OrgSignIn") {}

const command = <A extends ReadonlyArray<unknown>>(
  operation: string,
  run: (...args: A) => Promise<OrgSignInStatus>,
) =>
  Effect.fn(`OrgSignIn.${operation}`)(function* (...args: A) {
    return yield* Effect.tryPromise({
      try: () => run(...args),
      catch: (cause) =>
        new OrgSignInError({
          operation,
          reason:
            cause instanceof Error && cause.message.length > 0 ? cause.message : String(cause),
        }),
    });
  });

const make = Effect.gen(function* () {
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const settings = yield* ServerSettings.ServerSettingsService;
  const harnessEnvironment = yield* HarnessLaunchEnvironment.HarnessLaunchEnvironment;
  // exowatt: the server provides it with settings; without it the policy only stays stored.
  const orgPolicy = yield* Effect.serviceOption(OrgPolicy.OrgPolicy);
  const platform = yield* HostProcess.Platform;
  const runPromise = Effect.runPromiseWith(
    yield* Effect.context<HarnessLaunchEnvironment.HarnessLaunchEnvironment>(),
  );
  const { organization, connectUrl } = resolveOrgSignInServer(
    policy.document?.organization,
    BUILT_IN_ORG_SIGN_IN,
  );
  const readSecret = (name: string) =>
    runPromise(
      secrets.get(name).pipe(
        Effect.map(
          Option.match({
            onNone: () => null,
            onSome: (bytes) => new TextDecoder().decode(bytes),
          }),
        ),
      ),
    );
  const writeSecret = (name: string, value: string | null) =>
    runPromise(
      value === null ? secrets.remove(name) : secrets.set(name, new TextEncoder().encode(value)),
    );

  const phiInstanceId = ProviderInstanceId.make("phi");
  const controller = new OrgSignInController({
    organization,
    connectUrl,
    deviceName: `P3 Code on ${NodeOS.hostname()}`,
    load: () => readSecret(ORG_SIGN_IN_SECRET),
    save: (value) => writeSecret(ORG_SIGN_IN_SECRET, value),
    host: async () => {
      const env = harnessEnvironment.forChild();
      const home = env.HOME || NodeOS.homedir();
      return {
        platform,
        home,
        phiAgentDir: ExowattHarnessConfig.resolveHarnessLocations(home, env).phi.rootPath,
        secrets: { get: readSecret, set: writeSecret },
        run: makeNodeRun(env),
      };
    },
    configuredPhiBinary: () =>
      runPromise(
        settings.getSettings.pipe(
          Effect.map(ExowattHarnessConfig.phiBinaryPathFromSettings),
          Effect.orElseSucceed(() => undefined),
        ),
      ),
    phiInstallScript:
      PHI_DISTRIBUTION.installerUrl === undefined
        ? undefined
        : phiUpdateScript(PHI_DISTRIBUTION.installerUrl),
    setPhiBinaryPath: (binaryPath) =>
      runPromise(
        Effect.gen(function* () {
          const current = yield* settings.getSettings;
          const instance = current.providerInstances[phiInstanceId];
          const config =
            typeof instance?.config === "object" && instance.config !== null ? instance.config : {};
          yield* settings.updateSettings({
            providerInstances: {
              ...current.providerInstances,
              [phiInstanceId]: { ...instance, driver: "phi", config: { ...config, binaryPath } },
            },
          });
        }),
      ),
    upsertMcpServer: (server) =>
      runPromise(
        ExowattHarnessConfig.upsertHarnessMcpServer({
          harness: "phi",
          name: server.name,
          transport: "http",
          url: server.url,
          args: [],
          env: [],
        }),
      ).then(() => undefined),
    setDefaultModel: (instanceId, model, previousModel) =>
      runPromise(
        Effect.gen(function* () {
          const current = yield* settings.getSettings;
          yield* settings.updateSettings(
            orgDefaultModelPatch(
              current,
              { instanceId: ProviderInstanceId.make(instanceId), model },
              previousModel,
            ),
          );
        }),
      ),
    // exowatt: people who sign in with P3 Cloud get next-prompt chips on by default.
    enablePromptSuggestions: () =>
      runPromise(settings.updateSettings({ promptSuggestionsEnabled: true })).then(() => undefined),
    randomId: () => NodeCrypto.randomUUID(),
    setPolicy: (policy) =>
      Option.isNone(orgPolicy) ? Promise.resolve() : runPromise(orgPolicy.value.set(policy)),
    log: (message, detail) => {
      void runPromise(Effect.logWarning(message, detail ?? {}));
    },
  });

  const changes = yield* PubSub.sliding<OrgSignInStatus>(1);
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  controller.subscribe((status) => {
    runSync(PubSub.publish(changes, status));
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => controller.dispose()));
  yield* Effect.promise(() => controller.init());

  const status = Effect.sync(() => controller.status());
  const signIn = OrgSignIn.of({
    status,
    subscribeStatus: subscribeBeforeSnapshotWithoutMutex(changes, status),
    start: command("start", (input: OrgSignInStartInput) => controller.start(input)),
    cancel: command("cancel", () => controller.cancel()),
    refresh: command("refresh", () => controller.refresh()),
    signOut: command("signOut", () => controller.signOut()),
  });
  const environment = OrgSignInEnvironment.of({
    forPhi: Effect.promise(() => controller.phiEnvironment().catch(() => ({}))),
  });
  return Context.make(OrgSignIn, signIn).pipe(Context.add(OrgSignInEnvironment, environment));
});

/** Provides `OrgSignIn` and the `OrgSignInEnvironment` Phi sessions read, from one controller. */
export const layer = Layer.effectContext(make);
