// exowatt: stock T3 clients (the App Store mobile app) decode settings with upstream's contract,
// which rejects P3's "token" streaming mode and reads unconfigured Phi as disabled. Clients
// without EXOWATT_P3_SETTINGS_VALUES_CAPABILITY get upstream-valid values; saved settings and
// server behaviour are unchanged. Guarded by the upstream-contract decode in ws.test.ts.
import {
  EXOWATT_P3_SETTINGS_VALUES_CAPABILITY,
  type ProjectId,
  type ProjectSettingsOverrides,
  ProviderDriverKind,
  ProviderInstanceId,
  type ResponseStreamingMode,
  type ServerSettings,
  type ServerSettingsPatch,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts";

/** Whether the socket's client advertised P3's settings values (`clientCapabilities`). */
export function readsP3SettingsValues(capabilities: ReadonlyArray<string>): boolean {
  return capabilities.includes(EXOWATT_P3_SETTINGS_VALUES_CAPABILITY);
}

/** Upstream's `ResponseStreamingMode` literals. */
type UpstreamResponseStreamingMode = Exclude<ResponseStreamingMode, "token">;

/** `"token"` is P3-only; paragraph streaming is upstream's nearest (and default) mode. */
function upstreamResponseStreamingMode(mode: ResponseStreamingMode): UpstreamResponseStreamingMode {
  return mode === "token" ? "paragraph" : mode;
}

/**
 * Default instances P3 enables while unconfigured and upstream does not (upstream enables only
 * `codex` and `claudeAgent`). A stock client sees them as explicit enabled entries instead.
 */
export const P3_ONLY_DEFAULT_ENABLED_INSTANCES: ReadonlyArray<{
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
}> = [{ instanceId: ProviderInstanceId.make("phi"), driver: ProviderDriverKind.make("phi") }];

function upstreamProjectOverride(override: ProjectSettingsOverrides): ProjectSettingsOverrides {
  return override.responseStreamingMode === undefined
    ? override
    : {
        ...override,
        responseStreamingMode: upstreamResponseStreamingMode(override.responseStreamingMode),
      };
}

/** The settings a client without `EXOWATT_P3_SETTINGS_VALUES_CAPABILITY` is sent. */
export function settingsForStockClient(settings: ServerSettings): ServerSettings {
  const providerInstances = { ...settings.providerInstances };
  for (const { instanceId, driver } of P3_ONLY_DEFAULT_ENABLED_INSTANCES) {
    if (Object.hasOwn(providerInstances, instanceId)) continue;
    if (!resolveProjectProviderInstanceEnabled(settings, null, instanceId)) continue;
    providerInstances[instanceId] = { driver, enabled: true };
  }
  return {
    ...settings,
    responseStreamingMode: upstreamResponseStreamingMode(settings.responseStreamingMode),
    providerInstances,
    projectSettingsOverrides: Object.fromEntries(
      Object.entries(settings.projectSettingsOverrides).map(([projectId, override]) => [
        projectId,
        upstreamProjectOverride(override),
      ]),
    ) as ServerSettings["projectSettingsOverrides"],
  };
}

function changesOtherOverrideKeys(stored: object, sent: object): boolean {
  const keys = new Set([...Object.keys(stored), ...Object.keys(sent)]);
  keys.delete("responseStreamingMode");
  return [...keys].some(
    (key) =>
      JSON.stringify((stored as Record<string, unknown>)[key]) !==
      JSON.stringify((sent as Record<string, unknown>)[key]),
  );
}

/**
 * A stock client echoes the values it was shown (the mobile app resends a project's whole
 * override set and the whole `providerInstances` map), so undo the projection before saving:
 * a project override's echoed `"paragraph"` keeps a stored `"token"`, and the synthesized
 * `{ driver, enabled: true }` entry for an unconfigured P3 default instance is dropped.
 */
export function patchFromStockClient(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): ServerSettingsPatch {
  // A global write carries only the key the person changed, so its streaming mode is a real
  // choice and passes through. A project write resends the whole override set: a shown
  // "paragraph" beside some other changed key is an echo, one with nothing else changed a choice.
  let next = patch;
  if (patch.projectSettingsOverrides !== undefined) {
    const overrides = { ...patch.projectSettingsOverrides };
    for (const [projectId, override] of Object.entries(overrides)) {
      const storedOverride = current.projectSettingsOverrides[projectId as ProjectId];
      const stored = storedOverride?.responseStreamingMode;
      if (
        override?.responseStreamingMode === "paragraph" &&
        stored === "token" &&
        changesOtherOverrideKeys(storedOverride ?? {}, override)
      ) {
        overrides[projectId as ProjectId] = { ...override, responseStreamingMode: "token" };
      }
    }
    next = { ...next, projectSettingsOverrides: overrides };
  }
  if (patch.providerInstances !== undefined) {
    const instances = { ...patch.providerInstances };
    for (const { instanceId, driver } of P3_ONLY_DEFAULT_ENABLED_INSTANCES) {
      const sent = instances[instanceId];
      if (
        !Object.hasOwn(current.providerInstances, instanceId) &&
        sent !== undefined &&
        Object.keys(sent).length === 2 &&
        sent.driver === driver &&
        sent.enabled === true
      ) {
        delete instances[instanceId];
      }
    }
    next = { ...next, providerInstances: instances };
  }
  return next;
}
