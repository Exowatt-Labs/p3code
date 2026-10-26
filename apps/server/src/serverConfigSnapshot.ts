/**
 * The `ServerConfig` payload clients bootstrap from, shared by the WebSocket `server.getConfig`
 * RPC (and the config stream's snapshot) and the `server_config_get` MCP tool, so the capability
 * flags live in one place. Dependencies are passed in to keep the effect requirement-free.
 */
import type { EditorId, FileManagerRevealKind, ServerProvider } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import type * as ServerConfig from "./config.ts";
import type * as DirectEndpoints from "./environment/DirectEndpoints.ts";
import type * as RemoteOpenTargets from "./environment/RemoteOpenTargets.ts";
import type * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import type * as Keybindings from "./keybindings.ts";
import type * as EventLoopMonitor from "./observability/EventLoopMonitor.ts";
import { withUsageLimitsCommands } from "@t3tools/shared/usageLimits";

import type * as ExternalLauncher from "./process/externalLauncher.ts";
import type * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";
import type * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import * as ServerSettings from "./serverSettings.ts";
import type * as UsageLimitSources from "./usage/UsageLimitSources.ts";

/** Editor and reveal-kind discovery shell out; a slow probe degrades to "nothing discovered". */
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

export const resolveEditorConfig = Effect.fn("ws.resolveEditorConfig")(function* <E, R>(
  availableEditors: ReadonlyArray<EditorId>,
  revealKind: Effect.Effect<FileManagerRevealKind | undefined, E, R>,
) {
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

export function withoutWorkspaceSnapshots(
  providers: ReadonlyArray<ServerProvider>,
): ServerProvider[] {
  return providers.map(({ workspaceSnapshots: _workspaceSnapshots, ...provider }) => provider);
}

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
  readonly eventLoopMonitor: Context.Service.Shape<typeof EventLoopMonitor.EventLoopMonitor>;
}

export interface ServerConfigSnapshotOptions {
  /** Attach the usage-limit commands to provider snapshots (`server.getConfig` opt-in). */
  readonly usageLimitsCommand: boolean;
  /** Strip provider workspace snapshots; the client reads them on demand. */
  readonly workspaceSnapshotsOnDemand: boolean;
}

export const loadServerConfigSnapshot = Effect.fn("loadServerConfigSnapshot")(function* (
  services: ServerConfigSnapshotServices,
  options: ServerConfigSnapshotOptions = {
    usageLimitsCommand: false,
    workspaceSnapshotsOnDemand: false,
  },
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
    eventLoopMonitor,
  } = services;
  const keybindingsConfig = yield* keybindings.loadConfigState;
  const currentProviders = yield* providerRegistry.getProviders;
  const commandProviders = options.usageLimitsCommand
    ? withUsageLimitsCommands(currentProviders, yield* usageLimitSources.current)
    : currentProviders;
  const providers = options.workspaceSnapshotsOnDemand
    ? withoutWorkspaceSnapshots(commandProviders)
    : commandProviders;
  const settings = ServerSettings.redactServerSettingsForClient(yield* serverSettings.getSettings);
  const environment = yield* serverEnvironment.getDescriptor;
  const auth = yield* serverAuth.getDescriptor();
  const scratchWorkspaceRoot = yield* managedFolders.scratchRoot;
  const lastEventLoopStall = yield* eventLoopMonitor.latestNoticeableStall;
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
      ...(config.otlpTracesUrl !== undefined
        ? {
            otlpTracesUrl: config.otlpTracesUrl,
            otlpTracesSource: config.otlpTracesSource,
            otlpTracesVariable: config.otlpTracesVariable,
          }
        : {}),
      otlpTracesEnabled: config.otlpTracesUrl !== undefined,
      ...(config.otlpMetricsUrl !== undefined
        ? {
            otlpMetricsUrl: config.otlpMetricsUrl,
            otlpMetricsSource: config.otlpMetricsSource,
            otlpMetricsVariable: config.otlpMetricsVariable,
          }
        : {}),
      otlpMetricsEnabled: config.otlpMetricsUrl !== undefined,
      ...(config.otlpLogsUrl !== undefined
        ? {
            otlpLogsUrl: config.otlpLogsUrl,
            otlpLogsSource: config.otlpLogsSource,
            otlpLogsVariable: config.otlpLogsVariable,
          }
        : {}),
      otlpLogsEnabled: config.otlpLogsUrl !== undefined,
    },
    settings,
    shellResumeCompletionMarker: true,
    shellThreadFamilies: true,
    shellOlderSettled: true,
    threadResumeCompletionMarker: true,
    threadSnapshotPagination: true,
    threadFind: true,
    threadFindProgressive: true,
    ...Option.match(scratchWorkspaceRoot, {
      onNone: () => ({}),
      onSome: (root) => ({ scratchWorkspaceRoot: root }),
    }),
    newProjectsRoot: managedFolders.namedProjectsRoot,
    ...(lastEventLoopStall === undefined ? {} : { lastEventLoopStall }),
  };
});
