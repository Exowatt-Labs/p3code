import { PhiSettings, ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import { ServerConfig } from "../../config.ts";
import { FeadsService } from "../../feads/FeadsService.ts";
import * as HarnessLaunchEnvironment from "../HarnessLaunchEnvironment.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { makePhiTextGeneration } from "../../textGeneration/PhiTextGeneration.ts";
import { ProviderDriverError } from "../Errors.ts";
import { makePhiAdapter } from "../Layers/PhiAdapter.ts";
import {
  buildInitialPhiProviderSnapshot,
  checkPhiProviderStatus,
  enrichPhiSnapshot,
} from "../Layers/PhiProvider.ts";
import { ProviderEventLoggers } from "../Layers/ProviderEventLoggers.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "../ProviderDriver.ts";
import { mergeProviderInstanceEnvironment } from "../ProviderInstanceEnvironment.ts";
import type { ServerProviderDraft } from "../providerSnapshot.ts";
import {
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  normalizeCommandPath,
  type ProviderMaintenanceCapabilitiesResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "../providerMaintenance.ts";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "../providerUpdateSettings.ts";
import {
  PHI_INSTALLER_URL,
  PHI_VERSIONS_MANIFEST_URL,
  supportsPhiLiveModelSync,
} from "../phi/PhiRpc.ts";

const decodePhiSettings = Schema.decodeSync(PhiSettings);
const DRIVER_KIND = ProviderDriverKind.make("phi");
// exowatt: latest version comes from the Forca versions feed (URL package
// name → manifest lookup in providerMaintenance). The update re-runs the Forca
// installer: the standalone binary refuses `phi update --self` and names this
// exact command as the way to update. Download first, then run, so a failed
// download is an error rather than `sh` reading an empty pipe and exiting 0.
// The installer picks the build from `uname -m`, which lies under Rosetta: a
// server spawned by an x86_64 Electron installed an x86_64 phi on an Apple
// Silicon Mac (first live run). On a Mac that can run arm64, run it as arm64.
const PHI_UPDATE_SCRIPT = [
  "set -e",
  'installer="$(mktemp)"',
  `curl -fsSL "${PHI_INSTALLER_URL}" -o "$installer"`,
  'if [ "$(uname -s)" = Darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then arch -arm64 sh "$installer"; else sh "$installer"; fi',
  'rm -f "$installer"',
].join("; ");
const UPDATE: ProviderMaintenanceCapabilitiesResolver = {
  resolve: (context) =>
    Effect.gen(function* () {
      const manualOnly = makeManualOnlyProviderMaintenanceCapabilities({
        provider: DRIVER_KIND,
        packageName: PHI_VERSIONS_MANIFEST_URL,
      });
      if (context === null || context.platform === "win32") {
        return manualOnly;
      }

      // The curl installer owns ~/.local/share/phi/phi (or PHI_INSTALL_DIR/phi)
      // and stamps the install with phi-version.json. Do not offer an update for
      // an arbitrary binaryPath: re-running the installer would update a
      // different executable than the one the user selected.
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = context.env.HOME?.trim();
      const configuredInstallDir = context.env.PHI_INSTALL_DIR?.trim();
      const installDir =
        configuredInstallDir || (home ? path.join(home, ".local", "share", "phi") : null);
      if (installDir === null) {
        return manualOnly;
      }
      const installerBinary = path.join(installDir, "phi");
      if (normalizeCommandPath(context.realCommandPath) !== normalizeCommandPath(installerBinary)) {
        return manualOnly;
      }
      const hasInstallerStamp = yield* fileSystem
        .exists(path.join(installDir, "phi-version.json"))
        .pipe(Effect.orElseSucceed(() => false));
      if (!hasInstallerStamp) {
        return manualOnly;
      }

      return makeProviderMaintenanceCapabilities({
        provider: DRIVER_KIND,
        packageName: PHI_VERSIONS_MANIFEST_URL,
        updateExecutable: "sh",
        updateArgs: ["-c", PHI_UPDATE_SCRIPT],
        updateLockKey: "phi",
        updateCommand: `curl -fsSL ${PHI_INSTALLER_URL} | sh`,
        platform: context.platform,
        env: {
          ...context.env,
          PHI_INSTALL_DIR: installDir,
        },
      });
    }),
};

export type PhiDriverEnv =
  | BackgroundPolicy.BackgroundPolicy
  | ChildProcessSpawner.ChildProcessSpawner
  | Crypto.Crypto
  | FileSystem.FileSystem
  | FeadsService
  | HarnessLaunchEnvironment.HarnessLaunchEnvironment
  | HttpClient.HttpClient
  | Path.Path
  | ProviderEventLoggers
  | ServerConfig
  | ServerSettingsService;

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
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const crypto = yield* Crypto.Crypto;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const httpClient = yield* HttpClient.HttpClient;
      const serverSettings = yield* ServerSettingsService;
      const { cwd } = yield* ServerConfig;
      const harnessEnvironment = yield* HarnessLaunchEnvironment.forChild();
      const processEnv = mergeProviderInstanceEnvironment(environment, harnessEnvironment);
      // Exowatt: REQUIRED on purpose (see HarnessLaunchEnvironment). Phi only
      // publishes Agentwatch presence when the credential is in its own
      // environment, and an optional lookup here would fail silently the
      // moment the runtime wiring moved.
      const feads = yield* FeadsService;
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
      const resolveMaintenance = yield* makeCachedProviderMaintenanceResolution(
        resolveProviderMaintenanceCapabilitiesEffect(UPDATE, {
          binaryPath: effectiveConfig.binaryPath,
          env: processEnv,
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      );
      // Exowatt: the probe learns the installed Phi version; the adapter asks it
      // before mid-thread set_model. Unknown (probe not run yet) means yes.
      const probedVersion = yield* Ref.make<string | null>(null);
      const adapter = yield* makePhiAdapter(effectiveConfig, {
        environment: processEnv,
        instanceId,
        feadsCredential: Effect.map(feads.resolvedConfig, (config) => ({
          token: config.token,
          baseUrl: config.baseUrl,
        })),
        supportsLiveModelSync: Ref.get(probedVersion).pipe(
          Effect.map((version) => version === null || supportsPhiLiveModelSync(version)),
        ),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: "Failed to materialize the Phi runtime adapter.",
              cause,
            }),
        ),
      );
      const snapshotSettings = makeProviderSnapshotSettingsSource(effectiveConfig, serverSettings);
      const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<PhiSettings>>({
        resolveMaintenance,
        getSettings: snapshotSettings.getSettings,
        streamSettings: snapshotSettings.streamSettings,
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        initialSnapshot: (settings) =>
          buildInitialPhiProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
        // Exowatt: the probe brings a Phi below RECOMMENDED_PHI_VERSION up to
        // date itself (re-running the Forca installer) before reporting on it.
        checkProvider: resolveMaintenance().pipe(
          Effect.flatMap((maintenanceCapabilities) =>
            checkPhiProviderStatus(effectiveConfig, processEnv, cwd, {
              maintenanceCapabilities,
              httpClient,
              attemptedVersions: new Set<string>(),
            }),
          ),
          Effect.tap((snapshot) => Ref.set(probedVersion, snapshot.version)),
          Effect.map(stampIdentity),
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
        enrichSnapshot: ({ settings, snapshot: currentSnapshot, publishSnapshot }) =>
          resolveMaintenance().pipe(
            Effect.flatMap((maintenanceCapabilities) =>
              enrichPhiSnapshot({
                snapshot: currentSnapshot,
                maintenanceCapabilities,
                enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
                publishSnapshot,
                httpClient,
              }),
            ),
          ),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: `Failed to build Phi snapshot: ${cause.message ?? String(cause)}`,
              cause,
            }),
        ),
      );

      return {
        instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot,
        adapter,
        textGeneration: yield* makePhiTextGeneration(effectiveConfig, processEnv),
      } satisfies ProviderInstance;
    }),
};
