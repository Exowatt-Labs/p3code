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
  isSupportedPhiVersion,
  makePhiRpcConnection,
  MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION,
  MINIMUM_PHI_VERSION,
  parsePhiCliVersion,
  parsePhiModelSlug,
  PhiRpcError,
  phiRecordField,
  phiRecordString,
  supportsPhiLiveModelSync,
} from "../phi/PhiRpc.ts";
import {
  buildServerProvider,
  isCommandMissingCause,
  providerModelsFromSettings,
  spawnAndCollect,
  type ServerProviderDraft,
} from "../providerSnapshot.ts";
import type { ProviderMaintenanceCapabilities } from "../providerMaintenance.ts";
import { enrichProviderSnapshotWithVersionAdvisory } from "../providerMaintenance.ts";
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
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const VERSION_PROBE_TIMEOUT_MS = 4_000;
const RPC_DISCOVERY_TIMEOUT_MS = 20_000;

export {
  isSupportedPhiVersion,
  MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION,
  MINIMUM_PHI_VERSION,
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
  const advertised = phiRecordField(model, "thinkingLevels");
  const levels = Array.isArray(advertised)
    ? advertised.filter(
        (value): value is (typeof THINKING_LEVELS)[number] =>
          typeof value === "string" && THINKING_LEVELS.includes(value as never),
      )
    : [...THINKING_LEVELS];
  if (levels.length === 0) return EMPTY_CAPABILITIES;
  return createModelCapabilities({
    optionDescriptors: [
      {
        id: "thinkingLevel",
        label: "Thinking",
        type: "select",
        options: levels.map((level) => ({
          id: level,
          label: level === "off" ? "Off" : level[0]!.toUpperCase() + level.slice(1),
          ...(level === "medium" ? { isDefault: true } : {}),
        })),
        ...(levels.includes("medium") ? { currentValue: "medium" } : {}),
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
        message: `Phi v${version} is too old. Upgrade to v${MINIMUM_PHI_VERSION} or newer.`,
      },
    });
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
        version,
        status: "warning",
        auth: { status: "unknown" },
        message: `Phi ${MINIMUM_PHI_VERSION}+ is required; model discovery failed.`,
      },
    });
  }
  const liveModelSyncAdvisory = phiLiveModelSyncAdvisory(version);
  return buildServerProvider({
    presentation: PHI_PRESENTATION,
    enabled: true,
    checkedAt,
    models: discovered.value,
    probe: {
      installed: true,
      version,
      status: liveModelSyncAdvisory === undefined ? "ready" : "warning",
      auth: { status: discovered.value.length > 1 ? "authenticated" : "unknown" },
      ...(liveModelSyncAdvisory === undefined ? {} : { message: liveModelSyncAdvisory }),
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
