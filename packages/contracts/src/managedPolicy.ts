import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { CliArgsString, isNonBlank, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceEnvironmentVariableName } from "./providerInstance.ts";
import { isRuntimeModeAbove, RuntimeMode } from "./providerPolicy.ts";
import { disallowedProviderMessage, orgDisallowedProviderMessage } from "./settings.ts";

/**
 * One server setting an administrator manages, keyed in the policy by its dot path in the
 * encoded `ServerSettings` (for example `storageCleanup.logsAfterDays`). `locked: false`
 * replaces the built-in default; `locked: true` also stops users and agents from changing it.
 */
export const ManagedPolicySetting = Schema.Struct({
  value: Schema.Unknown,
  locked: Schema.Boolean,
});
export type ManagedPolicySetting = typeof ManagedPolicySetting.Type;

/**
 * Fields an administrator pins on every instance of one driver, merged over the user's instance
 * when settings are read. `binaryPath` and `launchArgs` land in the driver's `config`, so a driver
 * without that config field rejects the policy. `locked: false` fills only what the user left empty.
 */
export const ManagedProviderInstance = Schema.Struct({
  locked: Schema.Boolean,
  environment: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ name: ProviderInstanceEnvironmentVariableName, value: Schema.String }),
    ),
  ),
  binaryPath: Schema.optionalKey(TrimmedNonEmptyString),
  launchArgs: Schema.optionalKey(CliArgsString.check(isNonBlank)),
});
export type ManagedProviderInstance = typeof ManagedProviderInstance.Type;

/**
 * exowatt: per driver, the only model slugs P3 Code offers and runs. Only `phi` can be limited;
 * the first slug is where a selection of any other model falls back.
 */
export const ManagedAllowedModels = Schema.Record(
  ProviderDriverKind,
  Schema.NonEmptyArray(TrimmedNonEmptyString),
);
export type ManagedAllowedModels = typeof ManagedAllowedModels.Type;

export const ManagedProviderLimits = Schema.Struct({
  /** Only these drivers run; instances of any other driver show as unavailable. */
  allowedDrivers: Schema.optionalKey(Schema.NonEmptyArray(ProviderDriverKind)),
  instances: Schema.optionalKey(Schema.Record(ProviderDriverKind, ManagedProviderInstance)),
  allowedModels: Schema.optionalKey(ManagedAllowedModels),
});
export type ManagedProviderLimits = typeof ManagedProviderLimits.Type;

/**
 * exowatt: the organization's simple Phi model picker: effort tiers (Phi thinking levels, in
 * order), each with the short-named models the organization puts there, in its order.
 */
export const ManagedPhiModelPicker = Schema.Struct({
  /** The tiers' efforts, in order. */
  efforts: Schema.Array(TrimmedNonEmptyString),
  models: Schema.Array(
    Schema.Struct({
      /** A Phi model slug the policy allows. */
      slug: TrimmedNonEmptyString,
      /** A short name without a version, such as `Opus`. */
      label: TrimmedNonEmptyString,
      /**
       * Whose logo it shows, such as `anthropic` or `openai`. If null or unsupported, the client
       * infers the vendor from the slug, then the label, and shows Phi's logo if neither matches.
       */
      vendor: Schema.NullOr(Schema.String),
      /** Per tier, the effort the gateway gets; null when the model takes none. */
      efforts: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
  /**
   * The tiers in order, each with its own models (slugs of `models`) in order. Absent from a
   * server older than tiers: every model under each effort, as `managedPhiModelPickerTiers` reads.
   */
  tiers: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        effort: TrimmedNonEmptyString,
        models: Schema.Array(TrimmedNonEmptyString),
      }),
    ),
  ),
});
export type ManagedPhiModelPicker = typeof ManagedPhiModelPicker.Type;

/** exowatt: the picker's tiers; one from before tiers lists every model under each effort. */
export const managedPhiModelPickerTiers = (
  picker: ManagedPhiModelPicker,
): NonNullable<ManagedPhiModelPicker["tiers"]> =>
  picker.tiers ??
  picker.efforts.map((effort) => ({
    effort,
    models: picker.models.map((model) => model.slug),
  }));

/**
 * How T3 Code updates itself. `auto` is the default: it checks, and installs only when a user
 * asks. `off` never checks, for machines that get T3 Code through MDM.
 */
export const ManagedUpdatesMode = Schema.Literals(["auto", "off"]);
export type ManagedUpdatesMode = typeof ManagedUpdatesMode.Type;

const HttpsUrl = TrimmedNonEmptyString.check(
  Schema.makeFilter((value: string) => /^https:\/\/[^\s/]+/i.test(value.trim()), {
    expected: "an https URL",
  }),
);

export const ManagedUpdatesPolicy = Schema.Struct({
  mode: ManagedUpdatesMode,
  /** A generic electron-updater feed the desktop app updates from instead of GitHub. */
  feedUrl: Schema.optionalKey(HttpsUrl),
  /** `false` makes the nightly channel unavailable. */
  allowNightly: Schema.optionalKey(Schema.Boolean),
});
export type ManagedUpdatesPolicy = typeof ManagedUpdatesPolicy.Type;

/** A kind of client the server may accept, mapped onto `ServerAuthPolicy`. */
export const ManagedPolicyClient = Schema.Literals(["desktop", "local-browser", "remote"]);
export type ManagedPolicyClient = typeof ManagedPolicyClient.Type;

/**
 * Restrictions that are not settings: users cannot opt out of them anywhere. For the boolean
 * capabilities, omitted means allowed and only `false` restricts.
 */
export const ManagedPolicyLimits = Schema.Struct({
  /** The broadest runtime mode any thread may be created in, switched to, or run turns in. */
  maxRuntimeMode: Schema.optionalKey(RuntimeMode),
  /** Clients the server accepts. Without `remote`, nothing off this machine can pair. */
  clients: Schema.optionalKey(Schema.NonEmptyArray(ManagedPolicyClient)),
  /** `false` turns T3 Connect off and unlinks this machine. */
  connect: Schema.optionalKey(Schema.Boolean),
  webhookTasks: Schema.optionalKey(Schema.Boolean),
  /** Can only turn product analytics off, never force it on. */
  telemetry: Schema.optionalKey(Schema.Boolean),
  browserCookieImport: Schema.optionalKey(Schema.Boolean),
  /** `false` turns the preview tunnel off: no client reaches this machine's loopback ports. */
  previewTunnel: Schema.optionalKey(Schema.Boolean),
  /** `false` turns a project's `worktreeLayout` commands off: none runs, approved or not. */
  worktreeLayoutCommands: Schema.optionalKey(Schema.Boolean),
  /** `false` turns links to other environments off, existing ones included; they can still be unlinked. */
  linkedEnvironments: Schema.optionalKey(Schema.Boolean),
  providers: Schema.optionalKey(ManagedProviderLimits),
  updates: Schema.optionalKey(ManagedUpdatesPolicy),
});
export type ManagedPolicyLimits = typeof ManagedPolicyLimits.Type;

/** The limits clients see: what the server enforces, which can be broader than the file says. */
export const ManagedPolicySummaryLimits = Schema.Struct({
  maxRuntimeMode: Schema.optionalKey(RuntimeMode),
  clients: Schema.optionalKey(Schema.NonEmptyArray(ManagedPolicyClient)),
  /** `false` also when `clients` leaves out `remote`, since Connect is remote access. */
  connect: Schema.optionalKey(Schema.Boolean),
  webhookTasks: Schema.optionalKey(Schema.Boolean),
  telemetry: Schema.optionalKey(Schema.Boolean),
  browserCookieImport: Schema.optionalKey(Schema.Boolean),
  previewTunnel: Schema.optionalKey(Schema.Boolean),
  worktreeLayoutCommands: Schema.optionalKey(Schema.Boolean),
  linkedEnvironments: Schema.optionalKey(Schema.Boolean),
  providers: Schema.optionalKey(
    Schema.Struct({
      /** Absent means every driver is allowed. */
      allowedDrivers: Schema.optionalKey(Schema.NonEmptyArray(ProviderDriverKind)),
      /**
       * Per driver, the instance fields users cannot change, as dot paths into the instance
       * envelope: `config.binaryPath`, `config.launchArgs`, `environment.<NAME>`. A bare
       * `environment` means every variable, as under `maxRuntimeMode`, where each driver's
       * launch configuration belongs to the administrator.
       */
      lockedInstanceFields: Schema.optionalKey(
        Schema.Record(ProviderDriverKind, Schema.Array(Schema.String)),
      ),
      /** exowatt: absent means every model; a driver without an entry offers every model. */
      allowedModels: Schema.optionalKey(ManagedAllowedModels),
      /**
       * exowatt: the drivers the organization's P3 Cloud policy turns on (P3's built-in Phi-only
       * default until one arrives), before the machine policy narrows them. Present only while
       * "Sign in with <organization>" is on; tells clients who to ask about a missing provider.
       */
      orgAllowedDrivers: Schema.optionalKey(Schema.NonEmptyArray(ProviderDriverKind)),
      /** exowatt: present only when the organization turns the simple Phi picker on. */
      phiModelPicker: Schema.optionalKey(ManagedPhiModelPicker),
      /**
       * exowatt: per allowed Phi model slug, the Phi thinking level the organization starts it
       * at until the person picks one. Present only when the organization sets one.
       */
      phiDefaultEfforts: Schema.optionalKey(Schema.Record(Schema.String, TrimmedNonEmptyString)),
    }),
  ),
  /** No `feedUrl`: it can carry a token, and only the desktop app, which reads the file, uses it. */
  updates: Schema.optionalKey(ManagedUpdatesPolicy.mapFields(Struct.omit(["feedUrl"]))),
});
export type ManagedPolicySummaryLimits = typeof ManagedPolicySummaryLimits.Type;

/**
 * The organization as an object: its name, plus the server users sign in to with
 * "Sign in with <organization>" (`connectUrl`). Without `connectUrl` it means the same as the
 * plain name; an empty `connectUrl` turns sign-in off, including a build's built-in server.
 */
export const ManagedPolicyOrganization = Schema.Struct({
  name: TrimmedNonEmptyString,
  connectUrl: Schema.optionalKey(
    Schema.Union([
      Schema.Literal(""),
      TrimmedNonEmptyString.check(
        Schema.makeFilter(
          (value: string) =>
            /^https:\/\/[^\s/]+/i.test(value.trim()) ||
            /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(value.trim()),
          { expected: "an https URL (or http on this machine, for testing)" },
        ),
      ),
    ]),
  ),
});
export type ManagedPolicyOrganization = typeof ManagedPolicyOrganization.Type;

/**
 * The machine-wide policy file an administrator deploys. Decoded with excess properties
 * rejected: a key this build does not know might be a restriction it cannot enforce, and
 * starting anyway would look managed without being managed.
 */
export const ManagedPolicyDocument = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  /** Shown to users as "Managed by <organization>"; the object form adds a sign-in server. */
  organization: Schema.Union([TrimmedNonEmptyString, ManagedPolicyOrganization]),
  supportUrl: Schema.optionalKey(TrimmedNonEmptyString),
  settings: Schema.optionalKey(Schema.Record(Schema.String, ManagedPolicySetting)),
  limits: Schema.optionalKey(ManagedPolicyLimits),
});
export type ManagedPolicyDocument = typeof ManagedPolicyDocument.Type;

/** The organization's display name, whichever form the policy uses. */
export function managedOrganizationName(
  organization: ManagedPolicyDocument["organization"],
): string {
  return typeof organization === "string" ? organization : organization.name;
}

/**
 * The server "Sign in with <organization>" talks to, undefined when the policy sets none, or
 * `""` when the policy turns sign-in off.
 */
export function managedOrganizationConnectUrl(
  organization: ManagedPolicyDocument["organization"],
): string | undefined {
  return typeof organization === "string" ? undefined : organization.connectUrl?.trim();
}

/** What clients learn about the policy: enough to explain a locked control, no values. */
export const ManagedPolicySummary = Schema.Struct({
  organization: TrimmedNonEmptyString,
  supportUrl: Schema.optionalKey(TrimmedNonEmptyString),
  /** Dot paths into `ServerSettings` that users cannot change. */
  lockedSettings: Schema.Array(Schema.String),
  /** What the server enforces; a missing key means no limit. */
  limits: Schema.optionalKey(ManagedPolicySummaryLimits),
});
export type ManagedPolicySummary = typeof ManagedPolicySummary.Type;

/** The message every surface shows when the policy stops an update. */
export function managedUpdatesMessage(organization: string): string {
  return `${organization} manages T3 Code updates.`;
}

/** The message when the policy allows only stable releases. */
export function managedNightlyDeniedMessage(organization: string): string {
  return `${managedUpdatesMessage(organization)} Only stable releases can be installed.`;
}

/** Whether `path` is locked itself, sits inside a locked setting, or contains one. */
export function isManagedSettingPath(
  summary: Pick<ManagedPolicySummary, "lockedSettings"> | undefined,
  path: string,
): boolean {
  if (summary === undefined) return false;
  return summary.lockedSettings.some(
    (locked) => locked === path || locked.startsWith(`${path}.`) || path.startsWith(`${locked}.`),
  );
}

/** The one shape users see when policy refuses something: "Example Corp's policy does not allow webhook tasks." */
export function managedPolicyDeniedMessage(organization: string, capability: string): string {
  return `${organization}'s policy does not allow ${capability}.`;
}

const RUNTIME_MODE_LABELS: Record<RuntimeMode, string> = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

/** "Example Corp limits threads to Auto-accept edits." */
export function managedRuntimeModeCeilingMessage(organization: string, ceiling: RuntimeMode) {
  return `${organization} limits threads to ${RUNTIME_MODE_LABELS[ceiling]}.`;
}

/** Why `mode` is unavailable on an environment with `summary`, or undefined when it is allowed. */
export function managedRuntimeModeDenial(
  summary: ManagedPolicySummary | undefined,
  mode: RuntimeMode,
): string | undefined {
  const ceiling = summary?.limits?.maxRuntimeMode;
  return summary !== undefined && ceiling !== undefined && isRuntimeModeAbove(mode, ceiling)
    ? managedRuntimeModeCeilingMessage(summary.organization, ceiling)
    : undefined;
}

/**
 * `mode` when the policy allows it, else the broadest of `modes` (narrowest first) that it does:
 * where a thread or task above the ceiling switches down to. Undefined when none is allowed.
 */
export function clampManagedRuntimeMode(
  summary: ManagedPolicySummary | undefined,
  mode: RuntimeMode,
  modes: ReadonlyArray<RuntimeMode> = RuntimeMode.literals,
): RuntimeMode | undefined {
  const ceiling = summary?.limits?.maxRuntimeMode;
  if (!isRuntimeModeAbove(mode, ceiling)) return mode;
  return modes.findLast((candidate) => !isRuntimeModeAbove(candidate, ceiling));
}

const CAPABILITY_LABELS = {
  remoteClients: "connecting from other devices",
  connect: "T3 Connect",
  webhookTasks: "webhook tasks",
  browserCookieImport: "importing browser cookies",
  previewTunnel: "opening this machine's local servers on other devices",
  worktreeLayoutCommands: "project worktree layout commands",
  linkedEnvironments: "linked environments",
} as const;

/** Why a capability is unavailable on an environment with `summary`, or undefined when allowed. */
export function managedCapabilityDenial(
  summary: ManagedPolicySummary | undefined,
  capability: keyof typeof CAPABILITY_LABELS,
): string | undefined {
  const limits = summary?.limits;
  if (summary === undefined || limits === undefined) return undefined;
  const denied =
    capability === "remoteClients"
      ? limits.clients !== undefined && !limits.clients.includes("remote")
      : limits[capability] === false;
  return denied
    ? managedPolicyDeniedMessage(summary.organization, CAPABILITY_LABELS[capability])
    : undefined;
}

/** Whether the preview tunnel serves: the setting is on and no policy switches it off. */
export function allowsPreviewTunnel(config: {
  readonly settings: { readonly enablePreviewTunnel: boolean };
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}): boolean {
  return (
    config.settings.enablePreviewTunnel && config.managedPolicy?.limits?.previewTunnel !== false
  );
}

/** Whether the policy lets `driver` run; clients name it with their own provider label. */
export function isManagedDriverAllowed(
  summary: ManagedPolicySummary | undefined,
  driver: ProviderDriverKind,
): boolean {
  const allowed = summary?.limits?.providers?.allowedDrivers;
  return allowed === undefined || allowed.includes(driver);
}

/**
 * exowatt: why the policy keeps `driver` from running, or undefined when it may run. A driver the
 * organization's P3 Cloud policy leaves out is the organization's choice; any other is the
 * machine policy's.
 */
export function managedDriverDenial(
  summary: ManagedPolicySummary | undefined,
  driver: ProviderDriverKind,
  label: string,
): string | undefined {
  if (isManagedDriverAllowed(summary, driver)) return undefined;
  const org = summary?.limits?.providers?.orgAllowedDrivers;
  return org !== undefined && !org.includes(driver)
    ? orgDisallowedProviderMessage(summary?.organization, label)
    : disallowedProviderMessage(summary?.organization, label);
}

/** exowatt: whether the policy lets `driver` run `model`; a driver it does not limit runs any. */
export function isManagedModelAllowed(
  summary: Pick<ManagedPolicySummary, "limits"> | undefined,
  driver: ProviderDriverKind,
  model: string,
): boolean {
  const allowed = summary?.limits?.providers?.allowedModels?.[driver];
  return allowed === undefined || allowed.includes(model);
}

/**
 * exowatt: `model` when the policy allows it, else where it falls back: the first allowed slug,
 * which is the organization's default model whenever the policy allows that one.
 */
export function managedModelFallback(
  summary: Pick<ManagedPolicySummary, "limits"> | undefined,
  driver: ProviderDriverKind,
  model: string,
): string {
  const allowed = summary?.limits?.providers?.allowedModels?.[driver];
  return allowed === undefined || allowed.includes(model) ? model : allowed[0];
}

/** Why updates are unavailable on an environment with `summary`, or undefined when allowed. */
export function managedUpdatesDenial(summary: ManagedPolicySummary | undefined) {
  return summary?.limits?.updates?.mode === "off"
    ? managedUpdatesMessage(summary.organization)
    : undefined;
}
