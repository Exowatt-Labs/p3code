import {
  EXOWATT_AGENT_PROFILE_OPTION_ID,
  EXOWATT_RELAY_AGENT_PROFILE,
  type ModelCapabilities,
  type PhiSettings,
  type ProviderOptionDescriptor,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import { buildPhiRpcLaunch, resolvePhiLaunchArgs } from "../phi/PhiLaunch.ts";
import {
  DEFAULT_PHI_BINARY,
  isRecommendedPhiVersion,
  isSupportedPhiVersion,
  makePhiRpcConnection,
  MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION,
  MINIMUM_PHI_VERSION,
  parsePhiCliVersion,
  parsePhiModelSlug,
  PhiRpcError,
  phiRecordField,
  phiRecordString,
  RECOMMENDED_PHI_VERSION,
  supportsPhiLiveModelSync,
} from "../phi/PhiRpc.ts";
import {
  phiDefaultThinkingLevel,
  phiSupportedThinkingLevels,
  type PhiThinkingLevel,
} from "../phi/PhiThinkingLevels.ts";
import {
  buildServerProvider,
  isCommandMissingCause,
  providerModelsFromSettings,
  spawnAndCollect,
  type ServerProviderDraft,
} from "../providerSnapshot.ts";
import type { ProviderMaintenanceCapabilities } from "../providerMaintenance.ts";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  resolveLatestProviderVersion,
} from "../providerMaintenance.ts";
import { causeErrorTag } from "@t3tools/shared/observability";
import { HttpClient } from "effect/unstable/http";

const PHI_PRESENTATION = {
  displayName: "Phi",
  badgeLabel: "Stable Adapter",
  showInteractionModeToggle: false,
} as const;
// Exowatt: every Phi model can run as the Command Center relay. The option
// rides ModelSelection.options, so the composer's traits picker shows it with
// no extra UI and the adapter sees it on every session start.
const EXOWATT_AGENT_PROFILE_DESCRIPTOR: ProviderOptionDescriptor = {
  id: EXOWATT_AGENT_PROFILE_OPTION_ID,
  label: "Role",
  description:
    "Command Center relay: passes your messages and decisions to other threads verbatim and waits on them. Thinking off, no planning, no file or shell tools.",
  type: "select",
  options: [
    { id: "standard", label: "Standard", isDefault: true },
    { id: EXOWATT_RELAY_AGENT_PROFILE, label: "Command Center relay" },
  ],
  currentValue: "standard",
};
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [EXOWATT_AGENT_PROFILE_DESCRIPTOR],
});
const VERSION_PROBE_TIMEOUT_MS = 4_000;
const RPC_DISCOVERY_TIMEOUT_MS = 20_000;

export {
  isRecommendedPhiVersion,
  isSupportedPhiVersion,
  MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION,
  MINIMUM_PHI_VERSION,
  RECOMMENDED_PHI_VERSION,
  supportsPhiLiveModelSync,
};

/**
 * Exowatt: a Phi that clears the floor but predates live model sync still
 * works; the composer's mid-thread model change just lands with the next
 * message. Say so once on the provider row instead of failing the provider.
 */
export function phiLiveModelSyncAdvisory(version: string): string | undefined {
  return supportsPhiLiveModelSync(version)
    ? undefined
    : `Phi v${version} predates live model switching (needs v${MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION}+); model changes apply from your next message.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Predicate.isObject(value) && !Array.isArray(value);
}

function phiThinkingCapabilities(model: Record<string, unknown>): ModelCapabilities {
  if (model.reasoning !== true) return EMPTY_CAPABILITIES;
  const levels = phiSupportedThinkingLevels(model);
  if (levels.length === 0) return EMPTY_CAPABILITIES;
  // The offered default has to be a level this model actually supports;
  // pinning `medium` on a model without it produced gateway `Invalid effort
  // level` errors.
  const defaultLevel: PhiThinkingLevel | undefined = phiDefaultThinkingLevel(levels);
  return createModelCapabilities({
    optionDescriptors: [
      {
        id: "thinkingLevel",
        label: "Thinking",
        type: "select",
        options: levels.map((level) => ({
          id: level,
          label: level === "off" ? "Off" : level[0]!.toUpperCase() + level.slice(1),
          ...(level === defaultLevel ? { isDefault: true } : {}),
        })),
        ...(defaultLevel ? { currentValue: defaultLevel } : {}),
      },
      EXOWATT_AGENT_PROFILE_DESCRIPTOR,
    ],
  });
}

export function phiModelsFromRpc(
  input: unknown,
  customModels: ReadonlyArray<string> = [],
): ReadonlyArray<ServerProviderModel> {
  const dataModels = isRecord(input) ? phiRecordField(input, "models") : undefined;
  const seen = new Set<string>(["default"]);
  const discovered: ServerProviderModel[] = [
    {
      slug: "default",
      name: "Phi default",
      isCustom: false,
      isDefault: true,
      capabilities: EMPTY_CAPABILITIES,
    },
  ];
  if (Array.isArray(dataModels)) {
    for (const value of dataModels) {
      if (!isRecord(value)) continue;
      const provider = phiRecordString(value, "provider");
      const modelId = phiRecordString(value, "id");
      if (!provider || !modelId) continue;
      const slug = `${provider}/${modelId}`;
      if (seen.has(slug) || parsePhiModelSlug(slug) === null) continue;
      seen.add(slug);
      discovered.push({
        slug,
        name: phiRecordString(value, "name")?.trim() || slug,
        ...(provider ? { subProvider: provider } : {}),
        isCustom: false,
        capabilities: phiThinkingCapabilities(value),
      });
    }
  }
  return providerModelsFromSettings(discovered, customModels, EMPTY_CAPABILITIES);
}

const runPhiVersionCommand = (settings: PhiSettings, environment: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const command = settings.binaryPath || "phi";
    const spawnCommand = yield* resolveSpawnCommand(command, ["--version"], { env: environment });
    return yield* spawnAndCollect(
      command,
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: environment,
        shell: spawnCommand.shell,
      }),
    );
  });

const SELF_UPDATE_TIMEOUT_MS = 3 * 60_000;

/** Exowatt: what the probe needs to bring Phi up to RECOMMENDED_PHI_VERSION itself. */
export interface PhiSelfUpdateOptions {
  readonly maintenanceCapabilities: ProviderMaintenanceCapabilities;
  readonly httpClient: HttpClient.HttpClient;
  /**
   * Installed versions this provider instance already tried to update from. A
   * failed or no-op update must not re-run on every refresh; a different
   * installed version (someone reinstalled) gets a fresh attempt.
   */
  readonly attemptedVersions: Set<string>;
}

export type PhiSelfUpdateOutcome =
  | { readonly kind: "updated"; readonly from: string; readonly to: string }
  | { readonly kind: "skipped"; readonly reason: string };

function lastOutputLine(output: { readonly stdout: string; readonly stderr: string }): string {
  const lines = `${output.stderr}\n${output.stdout}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.at(-1) ?? "";
}

/**
 * Exowatt: a Phi below RECOMMENDED_PHI_VERSION is P3's problem to fix, not the
 * user's — P3 knows the version it needs, the Forca feed says what is
 * installable, and Phi ships its own updater. Runs at most once per installed
 * version per provider instance, and only when the feed can actually satisfy
 * the recommended version, so a stale feed or a broken updater degrades to the
 * plain advisory instead of a retry loop. Never fails: every outcome is a value.
 */
export const selfUpdatePhi = Effect.fn("selfUpdatePhi")(function* (
  settings: PhiSettings,
  environment: NodeJS.ProcessEnv,
  installedVersion: string,
  options: PhiSelfUpdateOptions,
): Effect.fn.Return<PhiSelfUpdateOutcome, never, ChildProcessSpawner.ChildProcessSpawner> {
  const update = options.maintenanceCapabilities.update;
  if (!update) {
    return {
      kind: "skipped",
      reason: "Phi has no one-click update command in this environment.",
    };
  }
  const label = `Automatic \`${update.command}\``;
  if (options.attemptedVersions.has(installedVersion)) {
    return {
      kind: "skipped",
      reason: `${label} already ran for v${installedVersion} this session; restart P3 Code to retry.`,
    };
  }
  options.attemptedVersions.add(installedVersion);

  const latest = yield* resolveLatestProviderVersion(options.maintenanceCapabilities).pipe(
    Effect.provideService(HttpClient.HttpClient, options.httpClient),
    Effect.orElseSucceed(() => null),
  );
  if (latest === null) {
    return {
      kind: "skipped",
      reason: `${label} was skipped: the Phi versions feed could not be reached.`,
    };
  }
  if (!isRecommendedPhiVersion(latest)) {
    return {
      kind: "skipped",
      reason: `${label} was skipped: the Phi versions feed only publishes v${latest}.`,
    };
  }

  yield* Effect.logInfo("Phi is below the version P3 Code is built against; running its updater.", {
    installedVersion,
    latest,
    recommended: RECOMMENDED_PHI_VERSION,
    command: update.command,
  });
  // The update capability names the bare `phi`; honour a configured binary
  // path so the Phi that gets updated is the one the probe just measured.
  const executable =
    update.executable === DEFAULT_PHI_BINARY
      ? settings.binaryPath || DEFAULT_PHI_BINARY
      : update.executable;
  const run = yield* Effect.gen(function* () {
    const spawnCommand = yield* resolveSpawnCommand(executable, update.args, { env: environment });
    return yield* spawnAndCollect(
      executable,
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: environment,
        shell: spawnCommand.shell,
      }),
    );
  }).pipe(Effect.timeoutOption(SELF_UPDATE_TIMEOUT_MS), Effect.result);
  if (Result.isFailure(run)) {
    const failure = run.failure;
    return {
      kind: "skipped",
      reason: `${label} could not start: ${failure instanceof Error ? failure.message : String(failure)}`,
    };
  }
  if (Option.isNone(run.success)) {
    return {
      kind: "skipped",
      reason: `${label} timed out after ${SELF_UPDATE_TIMEOUT_MS / 60_000} minutes.`,
    };
  }
  const result = run.success.value;
  if (result.code !== 0) {
    const tail = lastOutputLine(result);
    return {
      kind: "skipped",
      reason: `${label} exited with code ${result.code}${tail ? `: ${tail}` : "."}`,
    };
  }

  const reprobe = yield* runPhiVersionCommand(settings, environment).pipe(
    Effect.timeoutOption(VERSION_PROBE_TIMEOUT_MS),
    Effect.result,
  );
  const updatedVersion =
    Result.isSuccess(reprobe) && Option.isSome(reprobe.success) && reprobe.success.value.code === 0
      ? parsePhiCliVersion(`${reprobe.success.value.stdout}\n${reprobe.success.value.stderr}`)
      : null;
  if (updatedVersion === null) {
    return {
      kind: "skipped",
      reason: `${label} finished, but Phi's version could not be read afterwards.`,
    };
  }
  if (!isRecommendedPhiVersion(updatedVersion)) {
    return {
      kind: "skipped",
      reason: `${label} finished, but Phi still reports v${updatedVersion}.`,
    };
  }
  yield* Effect.logInfo("Phi self-update succeeded.", {
    from: installedVersion,
    to: updatedVersion,
  });
  return { kind: "updated", from: installedVersion, to: updatedVersion };
});

const discoverPhiModels = (settings: PhiSettings, environment: NodeJS.ProcessEnv, cwd: string) =>
  Effect.gen(function* () {
    const resolved = resolvePhiLaunchArgs(settings.launchArgs);
    if (!resolved.ok) {
      return yield* new PhiRpcError({
        operation: "launch",
        detail: resolved.message,
      });
    }
    const launch = buildPhiRpcLaunch({
      binaryPath: settings.binaryPath,
      launchArgs: resolved.args,
      environment,
      ephemeral: true,
    });
    const rpc = yield* makePhiRpcConnection({ ...launch, cwd });
    const models = yield* rpc.request({ type: "get_available_models" }, RPC_DISCOVERY_TIMEOUT_MS);
    yield* rpc.terminate;
    return phiModelsFromRpc(models, settings.customModels);
  }).pipe(Effect.scoped);

export function buildInitialPhiProviderSnapshot(
  settings: PhiSettings,
): Effect.Effect<ServerProviderDraft> {
  return Effect.map(DateTime.now, (now) =>
    buildServerProvider({
      presentation: PHI_PRESENTATION,
      enabled: settings.enabled,
      checkedAt: DateTime.formatIso(now),
      models: phiModelsFromRpc(undefined, settings.customModels),
      probe: settings.enabled
        ? {
            installed: true,
            version: null,
            status: "warning",
            auth: { status: "unknown" },
            message: "Checking Phi CLI availability...",
          }
        : {
            installed: false,
            version: null,
            status: "warning",
            auth: { status: "unknown" },
            message: "Phi is disabled in P3 Code settings.",
          },
    }),
  );
}

export const checkPhiProviderStatus = Effect.fn("checkPhiProviderStatus")(function* (
  settings: PhiSettings,
  environment: NodeJS.ProcessEnv,
  cwd: string,
  selfUpdate?: PhiSelfUpdateOptions,
): Effect.fn.Return<
  ServerProviderDraft,
  never,
  ChildProcessSpawner.ChildProcessSpawner | Crypto.Crypto
> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const fallbackModels = phiModelsFromRpc(undefined, settings.customModels);
  if (!settings.enabled) {
    return buildServerProvider({
      presentation: PHI_PRESENTATION,
      enabled: false,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "Phi is disabled in P3 Code settings.",
      },
    });
  }

  const versionResult = yield* runPhiVersionCommand(settings, environment).pipe(
    Effect.timeoutOption(VERSION_PROBE_TIMEOUT_MS),
    Effect.result,
  );
  if (Result.isFailure(versionResult)) {
    const error = versionResult.failure;
    return buildServerProvider({
      presentation: PHI_PRESENTATION,
      enabled: true,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: !isCommandMissingCause(error),
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: isCommandMissingCause(error)
          ? "Phi CLI (`phi`) is not installed or not on PATH."
          : "Failed to execute the Phi CLI health check.",
      },
    });
  }
  if (Option.isNone(versionResult.success)) {
    return buildServerProvider({
      presentation: PHI_PRESENTATION,
      enabled: true,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: true,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: "Phi CLI timed out while checking its version.",
      },
    });
  }
  const output = versionResult.success.value;
  const version = parsePhiCliVersion(`${output.stdout}\n${output.stderr}`);
  if (output.code !== 0) {
    return buildServerProvider({
      presentation: PHI_PRESENTATION,
      enabled: true,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: true,
        version,
        status: "error",
        auth: { status: "unknown" },
        message: "Phi CLI is installed but failed to run.",
      },
    });
  }
  if (version === null) {
    return buildServerProvider({
      presentation: PHI_PRESENTATION,
      enabled: true,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: true,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: `Unable to determine Phi's version. P3 Code requires Phi v${MINIMUM_PHI_VERSION} or newer.`,
      },
    });
  }
  // Compare the complete version: persist:false arrived during the 0.83.0-exo.N series,
  // and older builds silently persist set_model despite accepting the field.
  // Exowatt: below the version P3 is built against, fix Phi before reporting
  // on it. Only when that fails does the version decide between a usable
  // provider (warning) and an unusable one (error).
  let activeVersion = version;
  let selfUpdateNote: string | undefined;
  if (!isRecommendedPhiVersion(version)) {
    const outcome: PhiSelfUpdateOutcome = selfUpdate
      ? yield* selfUpdatePhi(settings, environment, version, selfUpdate)
      : { kind: "skipped", reason: "" };
    if (outcome.kind === "updated") {
      activeVersion = outcome.to;
      selfUpdateNote = `P3 Code updated Phi from v${outcome.from} to v${outcome.to}.`;
    } else {
      selfUpdateNote = outcome.reason.length > 0 ? outcome.reason : undefined;
      if (selfUpdateNote !== undefined) {
        // The provider row carries this too, but operators read server logs.
        yield* Effect.logWarning("Phi self-update did not bring Phi up to date.", {
          installedVersion: version,
          recommended: RECOMMENDED_PHI_VERSION,
          reason: selfUpdateNote,
        });
      }
      if (!isSupportedPhiVersion(version)) {
        return buildServerProvider({
          presentation: PHI_PRESENTATION,
          enabled: true,
          checkedAt,
          models: fallbackModels,
          probe: {
            installed: true,
            version,
            status: "error",
            auth: { status: "unknown" },
            message: [
              `Phi v${version} is too old. Upgrade to v${MINIMUM_PHI_VERSION} or newer.`,
              selfUpdateNote,
            ]
              .filter((part): part is string => part !== undefined)
              .join(" "),
          },
        });
      }
    }
  }

  const discovered = yield* discoverPhiModels(settings, environment, cwd).pipe(Effect.exit);
  if (discovered._tag === "Failure") {
    yield* Effect.logWarning("Phi RPC model discovery failed.", {
      errorTag: causeErrorTag(discovered.cause),
    });
    return buildServerProvider({
      presentation: PHI_PRESENTATION,
      enabled: true,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: true,
        version: activeVersion,
        status: "warning",
        auth: { status: "unknown" },
        message: `Phi ${MINIMUM_PHI_VERSION}+ is required; model discovery failed.`,
      },
    });
  }
  const liveModelSyncAdvisory = phiLiveModelSyncAdvisory(activeVersion);
  const message = [liveModelSyncAdvisory, selfUpdateNote]
    .filter((part): part is string => part !== undefined)
    .join(" ");
  return buildServerProvider({
    presentation: PHI_PRESENTATION,
    enabled: true,
    checkedAt,
    models: discovered.value,
    probe: {
      installed: true,
      version: activeVersion,
      status: liveModelSyncAdvisory === undefined ? "ready" : "warning",
      auth: { status: discovered.value.length > 1 ? "authenticated" : "unknown" },
      ...(message.length > 0 ? { message } : {}),
    },
  });
});

export const enrichPhiSnapshot = (input: {
  readonly snapshot: ServerProvider;
  readonly maintenanceCapabilities: ProviderMaintenanceCapabilities;
  readonly enableProviderUpdateChecks?: boolean;
  readonly publishSnapshot: (snapshot: ServerProvider) => Effect.Effect<void>;
  readonly httpClient: HttpClient.HttpClient;
}): Effect.Effect<void> =>
  enrichProviderSnapshotWithVersionAdvisory(input.snapshot, input.maintenanceCapabilities, {
    enableProviderUpdateChecks: input.enableProviderUpdateChecks,
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, input.httpClient),
    Effect.flatMap(input.publishSnapshot),
    Effect.catchCause((cause) =>
      Effect.logWarning("Phi version advisory enrichment failed.", {
        errorTag: causeErrorTag(cause),
      }),
    ),
    Effect.asVoid,
  );
