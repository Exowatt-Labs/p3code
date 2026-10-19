/**
 * The `ServerConfig` payload clients bootstrap from: the environment and auth
 * descriptors, keybindings, provider snapshots, redacted settings, and the
 * capability flags this build advertises.
 *
 * It lives here rather than in `ws.ts` because two transports now serve it —
 * the WebSocket `server.getConfig` RPC (and the config stream's snapshot) and
 * the `server_config_get` MCP tool — and a second copy would be a second set
 * of capability flags to forget to update.
 *
 * Dependencies are passed in rather than read from context so a caller that
 * already holds the services (the WebSocket handler layer) keeps a
 * requirement-free effect.
 */
import type { EditorId, FileManagerRevealKind } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import type * as ServerConfig from "./config.ts";
import type * as DirectEndpoints from "./environment/DirectEndpoints.ts";
import type * as RemoteOpenTargets from "./environment/RemoteOpenTargets.ts";
import type * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import type * as Keybindings from "./keybindings.ts";
import { withUsageLimitsCommands } from "@t3tools/shared/usageLimits";

import type * as ExternalLauncher from "./process/externalLauncher.ts";
import type * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";
import type * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import * as ServerSettings from "./serverSettings.ts";
import type * as UsageLimitSources from "./usage/UsageLimitSources.ts";

/**
 * Editor and reveal-kind discovery both shell out. A slow probe must not stall
 * the config read, so it degrades to "nothing discovered" instead.
 */
const CONFIG_DISCOVERY_TIMEOUT = Duration.seconds(5);

const resolveDiscoveryForConfig = <A, E, R>(
  discovery: Effect.Effect<A, E, R>,
  onTimeout: () => A,
) =>
  discovery.pipe(
    Effect.timeoutOption(CONFIG_DISCOVERY_TIMEOUT),
    Effect.map(Option.getOrElse(onTimeout)),
  );

export const resolveAvailableEditorsForConfig = <A, E, R>(
  discovery: Effect.Effect<ReadonlyArray<A>, E, R>,
) => resolveDiscoveryForConfig(discovery, () => []);

export const resolveFileManagerRevealKindForConfig = <E, R>(
  discovery: Effect.Effect<FileManagerRevealKind | undefined, E, R>,
) => resolveDiscoveryForConfig(discovery, () => undefined);

export const resolveEditorConfig = <E, R>(
  availableEditors: ReadonlyArray<EditorId>,
  revealKind: Effect.Effect<FileManagerRevealKind | undefined, E, R>,
) =>
  Effect.gen(function* () {
    const fileManagerRevealKind = availableEditors.includes("file-manager")
      ? yield* revealKind
      : undefined;
    return {
      availableEditors,
      ...(fileManagerRevealKind === undefined
        ? {}
        : {
            shellRevealInFileManager: true,
            shellRevealInFileManagerKind: fileManagerRevealKind,
          }),
    };
  });

export interface ServerConfigSnapshotServices {
  readonly keybindings: Keybindings.Keybindings["Service"];
  readonly providerRegistry: ProviderRegistry.ProviderRegistry["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly serverEnvironment: ServerEnvironment.ServerEnvironment["Service"];
  readonly serverAuth: EnvironmentAuth.EnvironmentAuth["Service"];
  readonly externalLauncher: ExternalLauncher.ExternalLauncher["Service"];
  readonly remoteOpenTargets: RemoteOpenTargets.RemoteOpenTargets["Service"];
  readonly directEndpoints: DirectEndpoints.DirectEndpoints["Service"];
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly managedFolders: ManagedProjectFolders.ManagedProjectFolders["Service"];
  readonly usageLimitSources: UsageLimitSources.UsageLimitSources["Service"];
}

export interface ServerConfigSnapshotOptions {
  /** Attach the usage-limit commands to provider snapshots (`server.getConfig` opt-in). */
  readonly usageLimitsCommand: boolean;
}

export const loadServerConfigSnapshot = Effect.fn("loadServerConfigSnapshot")(function* (
  services: ServerConfigSnapshotServices,
  options: ServerConfigSnapshotOptions = { usageLimitsCommand: false },
) {
  const {
    keybindings,
    providerRegistry,
    serverSettings,
    serverEnvironment,
    serverAuth,
    externalLauncher,
    remoteOpenTargets,
    directEndpoints,
    config,
    managedFolders,
    usageLimitSources,
  } = services;
  const keybindingsConfig = yield* keybindings.loadConfigState;
  const currentProviders = yield* providerRegistry.getProviders;
  const providers = options.usageLimitsCommand
    ? withUsageLimitsCommands(currentProviders, yield* usageLimitSources.current)
    : currentProviders;
  const settings = ServerSettings.redactServerSettingsForClient(yield* serverSettings.getSettings);
  const environment = yield* serverEnvironment.getDescriptor;
  const auth = yield* serverAuth.getDescriptor();
  const scratchWorkspaceRoot = yield* managedFolders.scratchRoot;
  const editorConfig = yield* resolveEditorConfig(
    yield* resolveAvailableEditorsForConfig(externalLauncher.resolveAvailableEditors()),
    resolveFileManagerRevealKindForConfig(externalLauncher.resolveFileManagerRevealKind()),
  );

  return {
    environment,
    auth,
    cwd: config.cwd,
    keybindingsConfigPath: config.keybindingsConfigPath,
    keybindings: keybindingsConfig.keybindings,
    issues: keybindingsConfig.issues,
    providers,
    ...editorConfig,
    remoteOpenTargets: yield* resolveAvailableEditorsForConfig(remoteOpenTargets.resolveTargets()),
    directEndpoints: yield* resolveAvailableEditorsForConfig(directEndpoints.resolve()),
    observability: {
      logsDirectoryPath: config.logsDir,
      localTracingEnabled: true,
      ...(config.otlpTracesUrl !== undefined ? { otlpTracesUrl: config.otlpTracesUrl } : {}),
      otlpTracesEnabled: config.otlpTracesUrl !== undefined,
      ...(config.otlpMetricsUrl !== undefined ? { otlpMetricsUrl: config.otlpMetricsUrl } : {}),
      otlpMetricsEnabled: config.otlpMetricsUrl !== undefined,
      ...(config.otlpLogsUrl !== undefined ? { otlpLogsUrl: config.otlpLogsUrl } : {}),
      otlpLogsEnabled: config.otlpLogsUrl !== undefined,
    },
    settings,
    shellResumeCompletionMarker: true,
    threadResumeCompletionMarker: true,
    threadSnapshotPagination: true,
    threadFind: true,
    threadFindProgressive: true,
    ...Option.match(scratchWorkspaceRoot, {
      onNone: () => ({}),
      onSome: (root) => ({ scratchWorkspaceRoot: root }),
    }),
    newProjectsRoot: managedFolders.namedProjectsRoot,
  };
});
