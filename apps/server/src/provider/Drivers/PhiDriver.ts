/**
 * Exowatt: `ProviderDriver` for Phi on upstream's Pi stack (flavored adapter, probe, text generation).
 * Phi's own part is distribution (versions feed and installer). Phi state lives in `~/.pi/agent`, so
 * continuation identity uses the default instance grouping.
 */
import {
  isManagedModelAllowed,
  type ManagedPolicySummary,
  managedModelFallback,
  type ModelSelection,
  PhiSettings,
  ProviderDriverKind,
  type SelectProviderOptionDescriptor,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { getModelSelectionPiThinkingLevelOptionValue } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import type { ProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenance";
import {
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  normalizeCommandPath,
  type ProviderMaintenanceCapabilitiesResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  buildInitialPiProviderSnapshot,
  checkPiProviderStatus,
  discoverPiCommandsForCwd,
  EMPTY_PI_MODEL_CAPABILITIES,
  enrichPiSnapshot,
  makePiTextGeneration,
  PI_PROVIDER_FLAVOR,
  type PiProviderFlavor,
} from "@t3tools/provider-pi/server";

import {
  PhiAdapterV2Driver,
  type PhiAdapterV2DriverEnv,
} from "../../orchestration-v2/Adapters/PhiAdapterV2.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  DEFAULT_PHI_BINARY,
  fetchPhiLatestVersion,
  isRecommendedPhiVersion,
  isSupportedPhiVersion,
  MINIMUM_PHI_VERSION,
  parsePhiCliVersion,
  PHI_DISTRIBUTION,
  RECOMMENDED_PHI_VERSION,
} from "../phi/PhiRpc.ts";

const decodePhiSettings = Schema.decodeSync(PhiSettings);
const DRIVER_KIND = ProviderDriverKind.make("phi");

export const PHI_PROVIDER_FLAVOR: PiProviderFlavor = {
  label: "Phi",
  presentation: { ...PI_PROVIDER_FLAVOR.presentation, displayName: "Phi" },
  defaultBinary: DEFAULT_PHI_BINARY,
  missingBinaryMessage: `Phi CLI (\`phi\`) is not installed or not on PATH.${
    PHI_DISTRIBUTION.installerUrl === undefined
      ? ""
      : ` Install with \`curl -fsSL ${PHI_DISTRIBUTION.installerUrl} | sh\`.`
  }`,
  minimumVersion: MINIMUM_PHI_VERSION,
  parseVersion: parsePhiCliVersion,
  isSupportedVersion: isSupportedPhiVersion,
  noModelsMessage:
    "Phi has no usable models. Run `phi` in a terminal and use /login, or configure an API key in ~/.pi/agent.",
};

// Latest version: the versions feed. Updates re-run the installer (the binary refuses
// `phi update --self`); download first so a failed download errors instead of `sh` exiting 0 on an
// empty pipe. `uname -m` lies under Rosetta, so a Mac that can run arm64 runs it as arm64.
export const phiUpdateScript = (installerUrl: string) =>
  [
    "set -e",
    'installer="$(mktemp)"',
    `curl -fsSL "${installerUrl}" -o "$installer"`,
    'if [ "$(uname -s)" = Darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then arch -arm64 sh "$installer"; else sh "$installer"; fi',
    'rm -f "$installer"',
  ].join("; ");

const UPDATE: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("PhiDriver.resolveMaintenance")(function* (context) {
    const manualOnly = makeManualOnlyProviderMaintenanceCapabilities({
      provider: DRIVER_KIND,
      packageName: null,
    });
    const installerUrl = PHI_DISTRIBUTION.installerUrl;
    if (context === null || context.platform === "win32" || installerUrl === undefined) {
      return manualOnly;
    }

    // The curl installer owns ~/.local/share/phi/phi (or PHI_INSTALL_DIR/phi)
    // and stamps the install with phi-version.json. Do not offer an update
    // for an arbitrary binaryPath: re-running the installer would update a
    // different executable than the one the user selected.
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = context.env.HOME?.trim();
    const configuredInstallDir = context.env.PHI_INSTALL_DIR?.trim();
    const installDir =
      configuredInstallDir || (home ? path.join(home, ".local", "share", "phi") : null);
    if (installDir === null) return manualOnly;
    const installerBinary = path.join(installDir, "phi");
    if (normalizeCommandPath(context.realCommandPath) !== normalizeCommandPath(installerBinary)) {
      return manualOnly;
    }
    const hasInstallerStamp = yield* fileSystem
      .exists(path.join(installDir, "phi-version.json"))
      .pipe(Effect.orElseSucceed(() => false));
    if (!hasInstallerStamp) return manualOnly;

    return makeProviderMaintenanceCapabilities({
      provider: DRIVER_KIND,
      packageName: null,
      updateExecutable: "sh",
      updateArgs: ["-c", phiUpdateScript(installerUrl)],
      updateLockKey: "phi",
      updateCommand: `curl -fsSL ${installerUrl} | sh`,
      platform: context.platform,
      env: { ...context.env, PHI_INSTALL_DIR: installDir },
    });
  }),
};

/** Phi is not on npm: its latest version only ever comes from the versions feed, if there is one. */
const withPhiLatestVersion =
  (httpClient: HttpClient.HttpClient) =>
  (capabilities: ProviderMaintenanceCapabilities): ProviderMaintenanceCapabilities => {
    const manifestUrl = PHI_DISTRIBUTION.versionsManifestUrl;
    if (manifestUrl === undefined) return { ...capabilities, latestVersion: null };
    return {
      ...capabilities,
      latestVersion: null,
      latestVersionCacheKey: manifestUrl,
      lookupLatestVersion: fetchPhiLatestVersion(manifestUrl).pipe(
        Effect.provideService(HttpClient.HttpClient, httpClient),
      ),
    };
  };

/**
 * Below RECOMMENDED_PHI_VERSION Phi works but persists every thread's model
 * pick as the user's default, so a ready snapshot says to update.
 */
export function withPhiRecommendation(snapshot: ServerProviderDraft): ServerProviderDraft {
  if (snapshot.status !== "ready" || snapshot.version === null) return snapshot;
  if (isRecommendedPhiVersion(snapshot.version) || snapshot.message) return snapshot;
  return {
    ...snapshot,
    message: `Phi ${snapshot.version} works, but update to ${RECOMMENDED_PHI_VERSION} or newer so model picks stay per thread.`,
  };
}

/** Phi's `default` model: whichever model Phi's own settings pick. */
const PHI_DEFAULT_MODEL = "default";

const allowedPhiModels = (summary: ManagedPolicySummary | undefined) =>
  summary?.limits?.providers?.allowedModels?.[DRIVER_KIND];

/**
 * Equal for policies that offer the same Phi models, simple picker (tiers included) and default
 * efforts. Either of the last two re-probes: sign-in has just made their models reasoning-capable
 * in Phi's models.json, and `selectPhiModels` marks default levels from them.
 */
export const phiModelLimitKey = (summary: ManagedPolicySummary | undefined) =>
  JSON.stringify([
    allowedPhiModels(summary) ?? null,
    summary?.limits?.providers?.phiModelPicker ?? null,
    summary?.limits?.providers?.phiDefaultEfforts ?? null,
  ]);

/**
 * exowatt: the Phi models P3 offers under the policy, out of those Phi lists, in the policy's
 * order (its default first). Phi's `default` stays, first, only while Phi's own default
 * (`activeModel`) is allowed. When none is left, the allowed slugs are offered as they are, so a
 * model can still be picked.
 */
const fallbackPhiModel = (
  slug: string,
  textGenerationModelSlugs: ReadonlySet<string> | undefined,
): ServerProviderModel => {
  const slash = slug.indexOf("/");
  return {
    slug,
    name: slug,
    ...(slash > 0 ? { subProvider: slug.slice(0, slash) } : {}),
    isCustom: false,
    capabilities: EMPTY_PI_MODEL_CAPABILITIES,
    ...(textGenerationModelSlugs !== undefined && !textGenerationModelSlugs.has(slug)
      ? { supportsTextGeneration: false }
      : {}),
  };
};

export function filterPhiModels(
  models: ReadonlyArray<ServerProviderModel>,
  summary: ManagedPolicySummary | undefined,
  activeModel: string | undefined,
  textGenerationModelSlugs?: ReadonlySet<string>,
): ReadonlyArray<ServerProviderModel> {
  const allowed = allowedPhiModels(summary);
  if (allowed === undefined) return models;
  const phiDefault = models.find((model) => model.slug === PHI_DEFAULT_MODEL);
  const kept = [
    ...(phiDefault !== undefined && activeModel !== undefined && allowed.includes(activeModel)
      ? [phiDefault]
      : []),
    ...allowed.flatMap((slug) => {
      if (slug === PHI_DEFAULT_MODEL) return [];
      return [
        models.find((candidate) => candidate.slug === slug) ??
          fallbackPhiModel(slug, textGenerationModelSlugs),
      ];
    }),
  ];
  if (kept.length > 0) return kept;
  return allowed.map((slug) => fallbackPhiModel(slug, textGenerationModelSlugs));
}

/** The option Phi's effort control writes (provider-pi `thinkingCapabilities.ts`). */
const PHI_THINKING_OPTION_ID = "thinkingLevel";

const phiThinkingDescriptor = (model: ServerProviderModel | undefined) =>
  model?.capabilities?.optionDescriptors?.find(
    (descriptor): descriptor is SelectProviderOptionDescriptor =>
      descriptor.id === PHI_THINKING_OPTION_ID && descriptor.type === "select",
  );

/** Phi's thinking levels, lowest to highest (phi `packages/ai/src/models.ts`). */
const PHI_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * The level Phi runs a model at when asked for `level`: Phi's `clampThinkingLevel`, which takes
 * `level` when the model has it, else the nearest higher level it has, else the nearest lower one.
 */
export function clampPhiThinkingLevel(
  level: string,
  available: ReadonlyArray<string>,
): string | undefined {
  if (available.includes(level)) return level;
  const index = PHI_THINKING_LEVELS.indexOf(level);
  if (index === -1) return undefined;
  const higher = PHI_THINKING_LEVELS.slice(index + 1).find((id) => available.includes(id));
  if (higher !== undefined) return higher;
  return PHI_THINKING_LEVELS.slice(0, index)
    .toReversed()
    .find((id) => available.includes(id));
}

/** `model` with `level` as its thinking default, or unchanged when it has no such option. */
function withDefaultThinkingLevel(model: ServerProviderModel, level: string): ServerProviderModel {
  const descriptor = phiThinkingDescriptor(model);
  if (descriptor === undefined) return model;
  const options = descriptor.options.map(({ isDefault: _isDefault, ...option }) =>
    option.id === level ? { ...option, isDefault: true } : option,
  );
  return {
    ...model,
    capabilities: {
      ...model.capabilities,
      optionDescriptors: model.capabilities?.optionDescriptors?.map((candidate) =>
        candidate === descriptor ? { ...descriptor, options } : candidate,
      ),
    },
  };
}

/** The level `model` runs `level` at (Phi clamps it), or undefined when it takes no effort. */
const phiRunsAt = (model: ServerProviderModel, level: string) => {
  const descriptor = phiThinkingDescriptor(model);
  return descriptor === undefined
    ? undefined
    : clampPhiThinkingLevel(
        level,
        descriptor.options.map((option) => option.id),
      );
};

/**
 * exowatt: the Phi models P3 offers (`filterPhiModels`), each marking the thinking level it runs
 * at before anyone picks one. The organization's default effort for a model wins; else, with the
 * simple picker, Phi's own default level, which Phi applies to every model (clamped, as
 * `clampPhiThinkingLevel`) but discovery marks only on Phi's own default model.
 */
export function selectPhiModels(
  models: ReadonlyArray<ServerProviderModel>,
  summary: ManagedPolicySummary | undefined,
  activeModel: string | undefined,
  textGenerationModelSlugs?: ReadonlySet<string>,
): ReadonlyArray<ServerProviderModel> {
  const offered = filterPhiModels(models, summary, activeModel, textGenerationModelSlugs);
  const providers = summary?.limits?.providers;
  const phiLevel =
    providers?.phiModelPicker === undefined
      ? undefined
      : phiThinkingDescriptor(models.find((model) => model.slug === activeModel))?.options.find(
          (option) => option.isDefault,
        )?.id;
  return offered.map((model) => {
    const orgLevel = providers?.phiDefaultEfforts?.[model.slug];
    const runs = orgLevel === undefined ? undefined : phiRunsAt(model, orgLevel);
    if (runs !== undefined) return withDefaultThinkingLevel(model, runs);
    const descriptor = phiThinkingDescriptor(model);
    if (
      phiLevel === undefined ||
      descriptor === undefined ||
      descriptor.options.some((option) => option.isDefault)
    ) {
      return model;
    }
    const phiRuns = phiRunsAt(model, phiLevel);
    return phiRuns === undefined ? model : withDefaultThinkingLevel(model, phiRuns);
  });
}

/**
 * exowatt: `selection` with the organization's default effort for its model when it names no
 * thinking level, so the turn runs where the picker shows it (`selectPhiModels`); a level the
 * person picked wins. Actual discovered models, when known, clamp it as Phi would.
 */
export function phiDefaultEffortSelection(
  selection: ModelSelection,
  summary: ManagedPolicySummary | undefined,
  activeModel: string | undefined,
  models: ReadonlyArray<ServerProviderModel>,
): ModelSelection {
  if (getModelSelectionPiThinkingLevelOptionValue(selection) !== undefined) return selection;
  const slug = selection.model === PHI_DEFAULT_MODEL ? activeModel : selection.model;
  const level =
    slug === undefined ? undefined : summary?.limits?.providers?.phiDefaultEfforts?.[slug];
  if (level === undefined) return selection;
  const known = models.find((model) => model.slug === slug);
  const runs = known === undefined ? level : phiRunsAt(known, level);
  if (runs === undefined) return selection;
  return {
    ...selection,
    options: [...(selection.options ?? []), { id: PHI_THINKING_OPTION_ID, value: runs }],
  };
}

/**
 * exowatt: what a Phi session or turn runs: a model the policy no longer allows runs on its
 * fallback, and without a picked level at the organization's default effort for that model.
 */
export const phiTurnSelection = (
  selection: ModelSelection,
  summary: ManagedPolicySummary | undefined,
  activeModel: string | undefined,
  models: ReadonlyArray<ServerProviderModel>,
): ModelSelection =>
  phiDefaultEffortSelection(
    allowedPhiSelection(selection, summary, activeModel),
    summary,
    activeModel,
    models,
  );

/**
 * exowatt: the selection a Phi turn runs: `selection` when the policy allows its model, else the
 * same selection on the policy's fallback (the organization's default when it is allowed, else
 * the first allowed model). `default` counts as Phi's own default model, when known.
 */
export function allowedPhiSelection(
  selection: ModelSelection,
  summary: ManagedPolicySummary | undefined,
  activeModel: string | undefined,
): ModelSelection {
  const model =
    selection.model === PHI_DEFAULT_MODEL ? (activeModel ?? selection.model) : selection.model;
  return isManagedModelAllowed(summary, DRIVER_KIND, model)
    ? selection
    : { ...selection, model: managedModelFallback(summary, DRIVER_KIND, model) };
}

/** exowatt: the Phi adapter with every model selection it is handed passed through `resolve`. */
export function withAllowedPhiModels(
  adapter: ProviderAdapter.ProviderAdapterV2["Service"],
  resolve: (selection: ModelSelection) => ModelSelection,
): ProviderAdapter.ProviderAdapterV2["Service"] {
  const optional = <I extends { readonly modelSelection?: ModelSelection | undefined }>(
    input: I,
  ): I =>
    input.modelSelection === undefined
      ? input
      : { ...input, modelSelection: resolve(input.modelSelection) };
  const guard = (
    runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
  ): ProviderAdapter.ProviderAdapterV2SessionRuntime => {
    const { compactThread, setModelSelection } = runtime;
    return {
      ...runtime,
      // Pi replaces its session snapshot as metadata changes.
      get providerSession() {
        return runtime.providerSession;
      },
      ensureThread: (input) =>
        runtime.ensureThread({ ...input, modelSelection: resolve(input.modelSelection) }),
      resumeThread: (input) => runtime.resumeThread(optional(input)),
      startTurn: (input) =>
        runtime.startTurn({ ...input, modelSelection: resolve(input.modelSelection) }),
      ...(compactThread === undefined
        ? {}
        : {
            compactThread: (input: ProviderAdapter.ProviderAdapterV2TurnInput) =>
              compactThread({ ...input, modelSelection: resolve(input.modelSelection) }),
          }),
      ...(setModelSelection === undefined
        ? {}
        : {
            setModelSelection: (selection: ModelSelection) => setModelSelection(resolve(selection)),
          }),
      forkThread: (input) => runtime.forkThread(optional(input)),
    };
  };
  return {
    ...adapter,
    openSession: (input) =>
      adapter
        .openSession({ ...input, modelSelection: resolve(input.modelSelection) })
        .pipe(Effect.map(guard)),
  };
}

export type PhiDriverEnv =
  | PhiAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | Path.Path;

const withInstanceIdentity =
  (input: {
    readonly instanceId: ProviderInstance["instanceId"];
    readonly displayName: string | undefined;
    readonly accentColor: string | undefined;
    readonly continuationGroupKey: string;
  }) =>
  (snapshot: ServerProviderDraft): ServerProvider => ({
    ...snapshot,
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    continuation: { groupKey: input.continuationGroupKey },
  });

export const PhiDriver: ProviderDriver<PhiSettings, PhiDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Phi",
    supportsMultipleInstances: true,
  },
  configSchema: PhiSettings,
  defaultConfig: (): PhiSettings => decodePhiSettings({}),
  create: Effect.fn("PhiDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const host = yield* ProviderHost.ProviderHost;
    const { cwd } = host.paths;
    const processEnv = yield* mergeProviderInstanceEnvironment(environment);
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const effectiveConfig = { ...config, enabled } satisfies PhiSettings;
    // exowatt: the policy's Phi models, read on every probe and turn (the organization's policy
    // can change while P3 runs). Tests build the driver without settings: then nothing is limited.
    const serverSettings = Option.getOrUndefined(
      yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
    );
    let activeModel: string | undefined;
    // exowatt: policy-only picker rows have no discovery metadata for turn defaults to clamp with.
    let discoveredModels: ReadonlyArray<ServerProviderModel> = [];
    const flavor: typeof PHI_PROVIDER_FLAVOR = {
      ...PHI_PROVIDER_FLAVOR,
      // exowatt: a policy's models show even when the person's Phi settings don't enable them.
      listAllModels: () => allowedPhiModels(serverSettings?.managedPolicy) !== undefined,
      selectModels: (models, context) => {
        activeModel = context.activeModel ?? activeModel;
        discoveredModels = models;
        return selectPhiModels(
          models,
          serverSettings?.managedPolicy,
          activeModel,
          context.textGenerationModelSlugs,
        );
      },
    };
    const resolveMaintenance = yield* makeCachedProviderMaintenanceResolution(
      resolveProviderMaintenanceCapabilitiesEffect(UPDATE, {
        binaryPath: effectiveConfig.binaryPath,
        env: processEnv,
      }).pipe(
        Effect.map(withPhiLatestVersion(httpClient)),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      ),
    );

    const phiAdapter = yield* PhiAdapterV2Driver.create({
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      config,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Phi orchestration adapter.",
            cause,
          }),
      ),
    );
    const orchestrationAdapter = withAllowedPhiModels(phiAdapter, (selection) =>
      phiTurnSelection(selection, serverSettings?.managedPolicy, activeModel, discoveredModels),
    );
    // exowatt: prompt-suggestion calls skip AGENTS.md, skills, memory and thinking: measured
    // ~1.3k prompt tokens and ~1.5 s on Haiku, against ~12k tokens and ~13 s without.
    const textGeneration = yield* makePiTextGeneration(effectiveConfig, processEnv, [
      "--no-context-files",
      "--no-skills",
      "--no-memory",
      "--thinking",
      "off",
    ]);

    const checkProvider = checkPiProviderStatus(effectiveConfig, processEnv, cwd, flavor).pipe(
      Effect.map((snapshot) => stampIdentity(withPhiRecommendation(snapshot))),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<PhiSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        buildInitialPiProviderSnapshot(settings.provider, flavor).pipe(Effect.map(stampIdentity)),
      checkProvider,
      enrichSnapshot: ({ settings, snapshot: currentSnapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((maintenanceCapabilities) =>
            enrichPiSnapshot({
              snapshot: currentSnapshot,
              maintenanceCapabilities,
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
              publishSnapshot,
            }),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Phi snapshot.",
            cause,
          }),
      ),
    );

    // exowatt: a new Phi model limit or simple picker re-probes, so the picker offers the models
    // it allows now with the effort levels sign-in set up.
    if (serverSettings?.managedPolicyChanges !== undefined) {
      let limit = phiModelLimitKey(serverSettings.managedPolicy);
      yield* serverSettings.managedPolicyChanges.pipe(
        Stream.runForEach((summary) => {
          const next = phiModelLimitKey(summary);
          if (next === limit) return Effect.void;
          limit = next;
          return snapshot.refresh.pipe(Effect.ignoreCause({ log: true }));
        }),
        Effect.forkScoped,
      );
    }

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      snapshotForCwd: (workspaceCwd) =>
        !effectiveConfig.enabled
          ? snapshot.getSnapshot
          : Effect.all([
              snapshot.getSnapshot,
              discoverPiCommandsForCwd(
                effectiveConfig,
                processEnv,
                workspaceCwd,
                PHI_PROVIDER_FLAVOR,
              ).pipe(
                Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                Effect.mapError(
                  (cause) =>
                    new ProviderDriverError({
                      driver: DRIVER_KIND,
                      instanceId,
                      detail: "Failed to discover Phi workspace commands.",
                      cause,
                    }),
                ),
              ),
            ]).pipe(
              Effect.map(([machineSnapshot, commands]) => ({
                ...machineSnapshot,
                ...commands,
                slashCommandsPending: false,
              })),
            ),
      orchestrationAdapter,
      textGeneration,
    } satisfies ProviderInstance;
  }),
};
