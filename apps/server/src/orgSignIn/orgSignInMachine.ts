// @effect-diagnostics nodeBuiltinImport:off - org sign-in owns phi's credential files and the macOS keychain.
// @effect-diagnostics globalDate:off - Date only names backups and stamps sync times.
// @effect-diagnostics globalFetch:off - plain async boundary, driven by OrgSignInController.
// @effect-diagnostics globalTimers:off - kills a child process that outlives its timeout.
// @effect-diagnostics extendsNativeError:off - thrown and caught inside this async module only.
/**
 * What "Sign in with <organization>" does to this machine, as plain async functions tests drive
 * against a temporary home: connect server calls, keys (macOS keychain behind a `!security …`
 * ref in phi's `auth.json`), phi's `models.json` and settings, hub login and bundles, sign-out.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { type ManagedPhiModelPicker, managedPhiModelPickerTiers } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
// The package root, as exowattHarnessConfig.ts explains: the pack config aliases the ESM entry.
import {
  applyEdits,
  type JSONPath,
  modify,
  parse as parseJsonc,
  type ParseError,
} from "jsonc-parser";

// Connect server wire (snake_case, the server's convention).

const DeviceStart = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verify_url: Schema.String,
  interval: Schema.Number,
  expires_in: Schema.Number,
  /** exowatt: where the browser signs in and comes straight back; absent from older servers. */
  authorize_url: Schema.optional(Schema.NullOr(Schema.String)),
});

const DevicePoll = Schema.Struct({
  status: Schema.String,
  token: Schema.optional(Schema.NullOr(Schema.String)),
});

/** Provider ids and bundle refs end up in a shell command and a phi prompt: keep them plain. */
const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BUNDLE_REF = /^[a-z0-9][a-z0-9_-]{0,63}\/[a-z0-9][a-z0-9_-]{0,63}(?:@\d{1,6})?$/i;
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Gateway keys are opaque tokens; anything with spaces or quotes is refused before it is stored. */
const GATEWAY_KEY = /^[A-Za-z0-9._~+/=-]{8,512}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;
const CREDENTIAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** A credential only ever sets a key or token variable, never PATH, NODE_OPTIONS and the like. */
const CREDENTIAL_ENV = /^[A-Z][A-Z0-9_]{0,62}_(?:API_KEY|KEY|TOKEN)$/;
/**
 * exowatt: OTLP headers (`name=value,name2=value2`) for `OTEL_EXPORTER_OTLP_HEADERS`. No spaces,
 * quotes or line breaks: the string goes into a keychain command line. P3 Cloud sends the same set.
 */
export const OTLP_HEADERS =
  /^[A-Za-z0-9-]+=[A-Za-z0-9._~+/=:%-]+(?:,[A-Za-z0-9-]+=[A-Za-z0-9._~+/=:%-]+)*$/;

/** An allow list; `null` or a missing key means no restriction. */
const AllowList = Schema.optional(
  Schema.NullOr(
    Schema.Struct({ allowed: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))) }),
  ),
);

/** exowatt: the provider and model policy (contract v1); every field may be missing or null. */
const BootstrapPolicy = Schema.Struct({
  schema_version: Schema.optional(Schema.NullOr(Schema.Number)),
  /** P3 Code driver ids; `phi` is always allowed. */
  providers: AllowList,
  /**
   * Phi model slugs (`<provider>/<model>`); empty means no restriction. `featured`, a subset of
   * `allowed`, are the organization's favorites; missing or null means none.
   */
  phi_models: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        allowed: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
        featured: Schema.optional(Schema.Unknown),
      }),
    ),
  ),
  default_model: Schema.optional(Schema.NullOr(Schema.String)),
  fingerprint: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * The simple Phi model picker, read by `decodeModelPicker`: a malformed one means the regular
   * picker, never a failed sign-in.
   */
  model_picker: Schema.optional(Schema.Unknown),
  /** Per model, the effort it starts at, read by `decodeDefaultEfforts` as leniently. */
  default_efforts: Schema.optional(Schema.Unknown),
});

// exowatt: the simple model picker (contract v1, tiers v2). Only `view: "simple"` exists.

/** Phi thinking levels, the only tiers a picker can show. */
const PHI_THINKING_LEVELS: ReadonlySet<string> = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
const DEFAULT_PICKER_EFFORTS = ["low", "medium", "high", "max"] as const;
/** A gateway `reasoning_effort` value, written into phi's `thinkingLevelMap`. */
const GATEWAY_EFFORT = /^[a-z][a-z0-9_-]{0,31}$/;
const PICKER_VENDORS: ReadonlySet<string> = new Set(["anthropic", "openai"]);

const ModelPickerWire = Schema.Struct({
  view: Schema.optional(Schema.NullOr(Schema.String)),
  efforts: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  models: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  tiers: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
});

const ModelPickerTierWire = Schema.Struct({
  effort: Schema.String,
  models: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
});

const ModelPickerModelWire = Schema.Struct({
  slug: Schema.String.check(Schema.isPattern(MODEL_ID)),
  label: Schema.optional(Schema.NullOr(Schema.String)),
  vendor: Schema.optional(Schema.NullOr(Schema.String)),
  efforts: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
});

const decodeModelPickerWire = Schema.decodeUnknownOption(ModelPickerWire);
const decodeModelPickerModelWire = Schema.decodeUnknownOption(ModelPickerModelWire);
const decodeModelPickerTierWire = Schema.decodeUnknownOption(ModelPickerTierWire);

/** The organization's tiers: each Phi thinking level once, its slugs once each, in order. */
function decodePickerTiers(
  raw: ReadonlyArray<unknown>,
): Array<{ effort: string; models: Array<string> }> {
  const tiers: Array<{ effort: string; models: Array<string> }> = [];
  for (const entry of raw) {
    const tier = Option.getOrNull(decodeModelPickerTierWire(entry));
    if (tier === null || !PHI_THINKING_LEVELS.has(tier.effort)) continue;
    if (tiers.some((kept) => kept.effort === tier.effort)) continue;
    const slugs = (tier.models ?? []).filter((slug): slug is string => typeof slug === "string");
    tiers.push({ effort: tier.effort, models: [...new Set(slugs)] });
  }
  return tiers;
}

/**
 * The bootstrap's `model_picker` as P3 keeps it; null (the regular picker) when missing, malformed,
 * another `view`, or without a tier holding a usable model. Unusable entries are dropped. Without
 * `tiers` (an older P3 Cloud) each effort, by default Low to Max, lists every model.
 */
export function decodeModelPicker(raw: unknown): ManagedPhiModelPicker | null {
  const picker = Option.getOrNull(decodeModelPickerWire(raw));
  if (picker === null || picker.view !== "simple") return null;
  const listed = [
    ...new Set(
      (picker.efforts ?? []).filter(
        (level): level is string => typeof level === "string" && PHI_THINKING_LEVELS.has(level),
      ),
    ),
  ];
  const tiers = picker.tiers == null ? null : decodePickerTiers(picker.tiers);
  const efforts =
    tiers?.map((tier) => tier.effort) ?? (listed.length > 0 ? listed : [...DEFAULT_PICKER_EFFORTS]);
  const models: Array<ManagedPhiModelPicker["models"][number]> = [];
  for (const entry of picker.models ?? []) {
    const model = Option.getOrNull(decodeModelPickerModelWire(entry));
    if (model === null) continue;
    const slash = model.slug.indexOf("/");
    if (slash <= 0 || slash === model.slug.length - 1) continue;
    if (!PROVIDER_ID.test(model.slug.slice(0, slash))) continue;
    if (models.some((kept) => kept.slug === model.slug)) continue;
    const levels = efforts.flatMap((tier) => {
      const value = model.efforts?.[tier];
      return typeof value === "string" && GATEWAY_EFFORT.test(value)
        ? [[tier, value] as const]
        : [];
    });
    models.push({
      slug: model.slug,
      label: model.label?.trim() || model.slug.slice(slash + 1),
      vendor: model.vendor != null && PICKER_VENDORS.has(model.vendor) ? model.vendor : null,
      efforts: levels.length > 0 ? Object.fromEntries(levels) : null,
    });
  }
  return restrictModelPicker(
    tiers === null ? { efforts, models } : { efforts, models, tiers },
    null,
  );
}

/**
 * The picker with only the models `allowed` lists (all of them when null), in a tier where
 * `models` has them: each tier keeps them in its order, a tier left empty goes, and with no tier
 * left it is null, the regular picker. `efforts` and `models` follow what remains.
 */
export function restrictModelPicker(
  picker: ManagedPhiModelPicker,
  allowed: ReadonlyArray<string> | null,
): ManagedPhiModelPicker | null {
  const listed = new Set(picker.models.map((model) => model.slug));
  const tiers = managedPhiModelPickerTiers(picker).flatMap((tier) => {
    const models = [...new Set(tier.models)].filter(
      (slug) => listed.has(slug) && (allowed === null || allowed.includes(slug)),
    );
    return models.length === 0 ? [] : [{ effort: tier.effort, models }];
  });
  if (tiers.length === 0) return null;
  const used = new Set(tiers.flatMap((tier) => tier.models));
  return {
    efforts: tiers.map((tier) => tier.effort),
    models: picker.models.filter((model) => used.has(model.slug)),
    tiers,
  };
}

const decodeFeaturedModelsWire = Schema.decodeUnknownOption(Schema.Array(Schema.String));

/** Malformed optional featured metadata is ignored instead of rejecting the bootstrap. */
export function decodeFeaturedModels(raw: unknown): ReadonlyArray<string> | null {
  const featured = Option.getOrNull(decodeFeaturedModelsWire(raw));
  if (featured === null) return null;
  const slugs = featured.map((slug) => slug.trim());
  return slugs.some((slug) => slug.length === 0) ? null : slugs;
}

/** exowatt: the featured Phi models `allowed` lists (all of them when null), in their order. */
export const restrictFeaturedModels = (
  featured: ReadonlyArray<string>,
  allowed: ReadonlyArray<string> | null,
): Array<string> =>
  [...new Set(featured)].filter((slug) => allowed === null || allowed.includes(slug));

// exowatt: the organization's default effort per model.

/** A model's default Phi thinking level, with the gateway effort per level for phi's models.json. */
export interface PhiDefaultEffort {
  readonly level: string;
  readonly efforts: Readonly<Record<string, string>>;
}

const DefaultEffortWire = Schema.Struct({
  level: Schema.String,
  efforts: Schema.Record(Schema.String, Schema.Unknown),
});
const decodeDefaultEffortsWire = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown),
);
const decodeDefaultEffortWire = Schema.decodeUnknownOption(DefaultEffortWire);

const isPhiModelSlug = (slug: string) => {
  const slash = slug.indexOf("/");
  return (
    MODEL_ID.test(slug) &&
    slash > 0 &&
    slash < slug.length - 1 &&
    PROVIDER_ID.test(slug.slice(0, slash))
  );
};

/**
 * The bootstrap's `default_efforts`, keeping the models with a Phi level and an efforts map (only
 * its usable entries). Anything malformed is left out, so it never fails a sign-in.
 */
export function decodeDefaultEfforts(raw: unknown): Record<string, PhiDefaultEffort> {
  const entries = Option.getOrNull(decodeDefaultEffortsWire(raw)) ?? {};
  const kept: Record<string, PhiDefaultEffort> = {};
  for (const [slug, value] of Object.entries(entries)) {
    const entry = Option.getOrNull(decodeDefaultEffortWire(value));
    if (entry === null || !isPhiModelSlug(slug) || !PHI_THINKING_LEVELS.has(entry.level)) continue;
    kept[slug] = {
      level: entry.level,
      efforts: Object.fromEntries(
        Object.entries(entry.efforts).filter(
          (pair): pair is [string, string] =>
            PHI_THINKING_LEVELS.has(pair[0]) &&
            typeof pair[1] === "string" &&
            GATEWAY_EFFORT.test(pair[1]),
        ),
      ),
    };
  }
  return kept;
}

/** The default efforts for only the models `allowed` lists (all of them when null). */
export function restrictDefaultEfforts<A>(
  efforts: Readonly<Record<string, A>>,
  allowed: ReadonlyArray<string> | null,
): Record<string, A> {
  return Object.fromEntries(
    Object.entries(efforts).filter(([slug]) => allowed === null || allowed.includes(slug)),
  );
}

/**
 * exowatt: telemetry contract v1. `headers` is a secret, sent only when this machine's
 * `telemetry_headers_sha256` does not match `headers_sha256`. Content capture is never in it.
 */
const BootstrapTelemetry = Schema.Struct({
  schema_version: Schema.optional(Schema.NullOr(Schema.Number)),
  enabled: Schema.Boolean,
  endpoint: Schema.optional(Schema.NullOr(Schema.String)),
  protocol: Schema.optional(Schema.NullOr(Schema.String)),
  headers: Schema.optional(Schema.NullOr(Schema.String)),
  headers_sha256: Schema.optional(Schema.NullOr(Schema.String)),
});

const Bootstrap = Schema.Struct({
  status: Schema.Literals(["ready", "pending_approval"]),
  message: Schema.optional(Schema.NullOr(Schema.String)),
  person: Schema.Struct({
    email: Schema.String,
    handle: Schema.optional(Schema.NullOr(Schema.String)),
    display_name: Schema.optional(Schema.NullOr(Schema.String)),
    avatar_url: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  tier: Schema.optional(Schema.NullOr(Schema.String)),
  hub_url: Schema.optional(Schema.NullOr(Schema.String)),
  gateway: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        provider: Schema.String.check(Schema.isPattern(PROVIDER_ID)),
        base_url: Schema.optional(Schema.NullOr(Schema.String)),
        api_key: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isPattern(GATEWAY_KEY)))),
        alias: Schema.optional(Schema.NullOr(Schema.String)),
        /** Gateway model names: phi's model ids under `provider`. */
        models: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
      }),
    ),
  ),
  /** Keys for other services, handed to the Phi sessions P3 starts as `env`. Checked per entry. */
  credentials: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          provider: Schema.optional(Schema.NullOr(Schema.String)),
          env: Schema.String,
          base_url: Schema.optional(Schema.NullOr(Schema.String)),
          model: Schema.optional(Schema.NullOr(Schema.String)),
          api_key: Schema.optional(Schema.NullOr(Schema.String)),
          sha256: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  ),
  bundles: Schema.optional(Schema.Array(Schema.String)),
  mcp_servers: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        url: Schema.String,
        auth: Schema.optional(Schema.String),
      }),
    ),
  ),
  defaults: Schema.optional(
    Schema.NullOr(Schema.Struct({ provider: Schema.String, model: Schema.String })),
  ),
  refresh_after_seconds: Schema.optional(Schema.Number),
  /** exowatt: which providers and Phi models P3 Code offers. Older servers send none. */
  policy: Schema.optional(Schema.NullOr(BootstrapPolicy)),
  /** exowatt: the org's OTel export settings for Phi. Older servers send none. */
  telemetry: Schema.optional(Schema.NullOr(BootstrapTelemetry)),
});
export type Bootstrap = typeof Bootstrap.Type;

const decodeDeviceStart = Schema.decodeUnknownSync(DeviceStart);
const decodeDevicePoll = Schema.decodeUnknownSync(DevicePoll);
/** Decodes a bootstrap answer; keys this build does not know are ignored. */
export const decodeBootstrap = Schema.decodeUnknownSync(Bootstrap);

/** The connect server answered with an HTTP error. 401 means the sign-in is gone. */
export class ConnectHttpError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
  }
}

const CONNECT_TIMEOUT_MS = 30_000;

async function connectPost(
  connectUrl: string,
  path: string,
  body: unknown,
  token?: string,
): Promise<unknown> {
  const response = await fetch(`${connectUrl.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    let detail = `The sign-in server answered ${response.status}.`;
    try {
      const parsed = JSON.parse(text) as { detail?: unknown; error?: unknown };
      // FastAPI's `detail`, or an OAuth-style `error` (the code exchange), top level or inside it.
      const nested = isObject(parsed.detail) ? parsed.detail.error : undefined;
      const reason = [parsed.detail, parsed.error, nested].find(
        (value): value is string => typeof value === "string" && value.length > 0,
      );
      if (reason !== undefined) detail = reason;
    } catch {
      // Not JSON (an edge's HTML page): the status line says enough.
    }
    throw new ConnectHttpError(response.status, detail);
  }
  return JSON.parse(text);
}

export const startDeviceFlow = async (connectUrl: string, deviceName: string) =>
  decodeDeviceStart(
    await connectPost(connectUrl, "/api/auth/device/start", { device_name: deviceName }),
  );

export const pollDeviceFlow = async (connectUrl: string, deviceCode: string) =>
  decodeDevicePoll(
    await connectPost(connectUrl, "/api/auth/device/poll", { device_code: deviceCode }),
  );

/**
 * exowatt: trade the code the browser brought back to this machine's loopback listener for the
 * token, with the PKCE verifier only this machine holds. Answers like an approved device poll.
 */
export const exchangeAuthorizationCode = async (
  connectUrl: string,
  input: { readonly code: string; readonly codeVerifier: string; readonly redirectUri: string },
) =>
  decodeDevicePoll(
    await connectPost(connectUrl, "/api/auth/device/poll", {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: input.redirectUri,
    }),
  );

export const fetchBootstrap = async (
  connectUrl: string,
  token: string,
  input: {
    readonly deviceId: string;
    readonly deviceName: string;
    readonly keySha256: string | null;
    /** Per credential id, the SHA-256 of the value this machine holds. */
    readonly credentialSha256: Readonly<Record<string, string>>;
    /** exowatt: the SHA-256 of the OTLP headers this machine holds, if any. */
    readonly telemetryHeadersSha256?: string | null;
  },
) =>
  decodeBootstrap(
    await connectPost(
      connectUrl,
      "/api/connect/bootstrap",
      {
        device_id: input.deviceId,
        device_name: input.deviceName,
        ...(input.keySha256 === null ? {} : { key_sha256: input.keySha256 }),
        ...(Object.keys(input.credentialSha256).length === 0
          ? {}
          : { credential_sha256: input.credentialSha256 }),
        ...(input.telemetryHeadersSha256
          ? { telemetry_headers_sha256: input.telemetryHeadersSha256 }
          : {}),
      },
      token,
    ),
  );

export const signOutRemote = (connectUrl: string, token: string, deviceId: string) =>
  connectPost(connectUrl, "/api/connect/signout", { device_id: deviceId }, token);

// This machine.

interface CommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface OrgSignInHost {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  /** Phi's agent directory (`~/.pi/agent`, or `PI_CODING_AGENT_DIR`). */
  readonly phiAgentDir: string;
  /** P3's owner-only secret store: where credentials live when there is no keychain. */
  readonly secrets: {
    readonly get: (name: string) => Promise<string | null>;
    readonly set: (name: string, value: string | null) => Promise<void>;
  };
  /** Run a program; rejects only when it cannot start (for example ENOENT). */
  readonly run: (
    command: string,
    args: ReadonlyArray<string>,
    options?: { readonly input?: string; readonly timeoutMs?: number },
  ) => Promise<CommandResult>;
}

export const sha256Hex = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

const KEYCHAIN_SERVICE = "P3 Code organization sign-in";

/** What phi's `auth.json` holds on macOS: a command phi runs to read the key from the keychain. */
export const keychainKeyRef = (provider: string) =>
  `!security find-generic-password -s '${KEYCHAIN_SERVICE}' -a '${provider}' -w`;

const usesKeychain = (host: OrgSignInHost) => host.platform === "darwin";

async function readJsonText(path: string): Promise<string> {
  try {
    return await NodeFSP.readFile(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw cause;
  }
}

/** Phi reads its config files as JSONC, so comments and trailing commas are valid here too. */
function parseJsonObject(path: string, raw: string): Record<string, unknown> {
  if (raw.trim().length === 0) return {};
  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(raw, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  if (errors.length > 0) throw new Error(`${path} is not valid JSON or JSONC.`);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  return parseJsonObject(path, await readJsonText(path));
}

/**
 * Sets `changes` in the JSONC file at `path`, leaving its comments and the rest of its text
 * as they were. Owner-only and atomic, like `writePrivateJson`.
 */
interface JsonEdit {
  readonly path: JSONPath;
  readonly value: unknown;
  /** Insert at the path's array index instead of replacing what is there. */
  readonly insert?: boolean;
}

async function writePrivateJsonEdits(
  path: string,
  raw: string,
  changes: ReadonlyArray<JsonEdit>,
): Promise<void> {
  let text = raw.trim().length === 0 ? "{}\n" : raw;
  const formattingOptions = {
    insertSpaces: !text.includes("\t"),
    tabSize: 2,
    eol: text.includes("\r\n") ? "\r\n" : "\n",
  };
  for (const change of changes) {
    text = applyEdits(
      text,
      modify(text, change.path, change.value, {
        formattingOptions,
        ...(change.insert === true ? { isArrayInsertion: true } : {}),
      }),
    );
  }
  await writePrivateText(path, text);
}

/** Owner-only atomic write: these files hold credentials. */
async function writePrivateJson(path: string, value: unknown): Promise<void> {
  await writePrivateText(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function writePrivateText(path: string, text: string): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
  const temporaryPath = `${path}.p3-${process.pid}-${Date.now()}.tmp`;
  await NodeFSP.writeFile(temporaryPath, text, {
    encoding: "utf8",
    mode: 0o600,
  });
  await NodeFSP.chmod(temporaryPath, 0o600);
  await NodeFSP.rename(temporaryPath, path);
}

const authPath = (host: OrgSignInHost) => NodePath.join(host.phiAgentDir, "auth.json");
const hubConfigPath = (host: OrgSignInHost) => NodePath.join(host.phiAgentDir, "hub.json");
const hubStatePath = (host: OrgSignInHost) => NodePath.join(host.phiAgentDir, "hub", "state.json");
const modelsPath = (host: OrgSignInHost) => NodePath.join(host.phiAgentDir, "models.json");
const settingsPath = (host: OrgSignInHost) => NodePath.join(host.phiAgentDir, "settings.json");

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const backupStamp = () => new Date().toISOString().replace(/[:.]/g, "-");

function entryKey(entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const key = (entry as { key?: unknown }).key;
  return typeof key === "string" ? key : undefined;
}

/** The key this machine holds for `provider`, or null: the keychain on macOS, auth.json elsewhere. */
export async function readLocalGatewayKey(
  host: OrgSignInHost,
  provider: string,
): Promise<string | null> {
  if (usesKeychain(host)) {
    const result = await host.run("security", [
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      provider,
      "-w",
    ]);
    const key = result.stdout.trim();
    return result.code === 0 && key.length > 0 ? key : null;
  }
  const kept = await host.secrets.get(gatewayKeySecret(provider));
  if (kept !== null && kept.length > 0) return kept;
  const key = entryKey((await readJsonObject(authPath(host)))[provider]);
  return key !== undefined && !key.startsWith("!") && key.length > 0 ? key : null;
}

/** Whether `auth.json`'s entry for `provider` is the one sign-in wrote. */
function isOurAuthEntry(entry: unknown, provider: string, keySha256: string | null): boolean {
  const key = entryKey(entry);
  if (key === undefined) return false;
  return key === keychainKeyRef(provider) || (keySha256 !== null && sha256Hex(key) === keySha256);
}

/** Where P3 keeps its own key off macOS while phi uses the person's own credential. */
const gatewayKeySecret = (provider: string) => `org-sign-in-gateway-key-${provider}`;

/**
 * Store a new gateway key and point phi at it. A credential already in `auth.json` for the same
 * provider that sign-in did not write (one the person set up themselves) stays: phi keeps using
 * it, and P3's key waits in the keychain or P3's secrets. Returns whether it kept one.
 */
export async function saveGatewayKey(
  host: OrgSignInHost,
  provider: string,
  key: string,
  previousKeySha256: string | null,
): Promise<boolean> {
  if (usesKeychain(host)) {
    // `security -i` reads the command from stdin, so the key never shows up in `ps`.
    const written = await host.run("security", ["-i"], {
      input: `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a "${provider}" -w "${key}"\n`,
    });
    if (written.code !== 0 || (await readLocalGatewayKey(host, provider)) !== key) {
      throw new Error("Could not save the key in the macOS keychain.");
    }
  }
  const path = authPath(host);
  const auth = await readJsonObject(path);
  const existing = auth[provider];
  const keep = existing !== undefined && !isOurAuthEntry(existing, provider, previousKeySha256);
  if (!usesKeychain(host)) await host.secrets.set(gatewayKeySecret(provider), keep ? key : null);
  if (keep) return true;
  auth[provider] = { type: "api_key", key: usesKeychain(host) ? keychainKeyRef(provider) : key };
  await writePrivateJson(path, auth);
  return false;
}

/**
 * Make sure phi still points at the key this machine holds (someone may have removed it from
 * auth.json). Returns whether the person's own credential there was kept instead.
 */
export async function repairGatewayKeyRef(
  host: OrgSignInHost,
  provider: string,
  key: string,
  keySha256: string,
): Promise<boolean> {
  const auth = await readJsonObject(authPath(host));
  if (isOurAuthEntry(auth[provider], provider, keySha256)) return false;
  return saveGatewayKey(host, provider, key, keySha256);
}

/** Remove the key from the keychain and the entry sign-in wrote; a key the person set stays. */
export async function removeGatewayKey(
  host: OrgSignInHost,
  provider: string,
  keySha256: string | null,
): Promise<void> {
  if (usesKeychain(host)) {
    await host.run("security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", provider]);
  } else {
    await host.secrets.set(gatewayKeySecret(provider), null);
  }
  const path = authPath(host);
  const auth = await readJsonObject(path);
  if (!isOurAuthEntry(auth[provider], provider, keySha256)) return;
  delete auth[provider];
  await writePrivateJson(path, auth);
}

// Credentials: keys for other services (Jev's TypeSafe key, say) that phi reads from its
// environment. Each gets its own keychain item on macOS and a P3 secret elsewhere.

export const isValidCredential = (credential: { readonly id: string; readonly env: string }) =>
  CREDENTIAL_ID.test(credential.id) && CREDENTIAL_ENV.test(credential.env);

/** Where one secret lives: a keychain item on macOS, a P3 secret elsewhere. */
interface SecretSlot {
  readonly service: string;
  readonly account: string;
  readonly secret: string;
}

const credentialSlot = (id: string): SecretSlot => ({
  service: `${KEYCHAIN_SERVICE}: ${id}`,
  account: id,
  secret: `org-sign-in-credential-${id}`,
});

/** exowatt: the org's OTLP headers. Its own namespace, so no credential id can collide. */
const TELEMETRY_SLOT: SecretSlot = {
  service: `${KEYCHAIN_SERVICE} telemetry`,
  account: "otlp-headers",
  secret: "org-sign-in-telemetry-headers",
};

async function readSecret(host: OrgSignInHost, slot: SecretSlot): Promise<string | null> {
  if (usesKeychain(host)) {
    const result = await host.run("security", [
      "find-generic-password",
      "-s",
      slot.service,
      "-a",
      slot.account,
      "-w",
    ]);
    const value = result.stdout.trim();
    return result.code === 0 && value.length > 0 ? value : null;
  }
  const value = await host.secrets.get(slot.secret);
  return value === null || value.length === 0 ? null : value;
}

/** `value` must already be checked against a pattern with no spaces, quotes or line breaks. */
async function saveSecret(host: OrgSignInHost, slot: SecretSlot, value: string, label: string) {
  if (!usesKeychain(host)) return host.secrets.set(slot.secret, value);
  const written = await host.run("security", ["-i"], {
    input: `add-generic-password -U -s "${slot.service}" -a "${slot.account}" -w "${value}"\n`,
  });
  if (written.code !== 0 || (await readSecret(host, slot)) !== value) {
    throw new Error(`Could not save ${label} in the macOS keychain.`);
  }
}

async function removeSecret(host: OrgSignInHost, slot: SecretSlot): Promise<void> {
  if (!usesKeychain(host)) return host.secrets.set(slot.secret, null);
  await host.run("security", ["delete-generic-password", "-s", slot.service, "-a", slot.account]);
}

export const readCredential = (host: OrgSignInHost, id: string) =>
  readSecret(host, credentialSlot(id));

export async function saveCredential(host: OrgSignInHost, id: string, value: string) {
  if (!GATEWAY_KEY.test(value)) throw new Error(`The server sent an unusable key for ${id}.`);
  await saveSecret(host, credentialSlot(id), value, `the key for ${id}`);
}

export const removeCredential = (host: OrgSignInHost, id: string) =>
  removeSecret(host, credentialSlot(id));

export const readTelemetryHeaders = (host: OrgSignInHost) => readSecret(host, TELEMETRY_SLOT);

export async function saveTelemetryHeaders(host: OrgSignInHost, value: string) {
  if (!OTLP_HEADERS.test(value)) throw new Error("The server sent unusable telemetry headers.");
  await saveSecret(host, TELEMETRY_SLOT, value, "the telemetry headers");
}

export const removeTelemetryHeaders = (host: OrgSignInHost) => removeSecret(host, TELEMETRY_SLOT);

// Phi's models.json and settings.json.

/**
 * The models enabled hub model bundles define for `provider`, by id (the first bundle wins),
 * layered beneath models.json.
 */
async function bundleModelEntries(
  host: OrgSignInHost,
  provider: string,
): Promise<Map<string, Record<string, unknown>>> {
  const state = await readJsonObject(hubStatePath(host)).catch(
    () => ({}) as Record<string, unknown>,
  );
  const rows = isObject(state.bundles) ? state.bundles : state;
  const entries = new Map<string, Record<string, unknown>>();
  for (const row of Object.values(rows)) {
    if (!isObject(row) || row.enabled !== true || typeof row.path !== "string") continue;
    if (!Array.isArray(row.kinds) || !row.kinds.includes("models")) continue;
    const layer = await readJsonObject(NodePath.join(row.path, "models", "models.json")).catch(
      () => ({}) as Record<string, unknown>,
    );
    const providers = isObject(layer.providers) ? layer.providers : {};
    const entry = providers[provider];
    const models = isObject(entry) && Array.isArray(entry.models) ? entry.models : [];
    for (const model of models) {
      if (isObject(model) && typeof model.id === "string" && !entries.has(model.id)) {
        entries.set(model.id, model);
      }
    }
  }
  return entries;
}

/** Copies models.json aside before P3's first change to it, so there is one backup ever. */
async function backUpModelsOnce(
  host: OrgSignInHost,
  path: string,
  config: Record<string, unknown>,
): Promise<void> {
  const backups = await NodeFSP.readdir(host.phiAgentDir).catch(() => [] as string[]);
  if (Object.keys(config).length > 0 && !backups.some((n) => n.startsWith("models.json.bak-p3-"))) {
    await NodeFSP.copyFile(path, `${path}.bak-p3-sign-in-${backupStamp()}`);
  }
}

/**
 * Make phi's `models.json` reach the gateway: create the provider when phi has none, else
 * update only its `baseUrl` and add model ids phi does not know yet. Never removes a model, and
 * skips ids a hub model bundle defines (models.json wins over bundles, so a bare `{ id }` would
 * hide the bundle's context window and costs). Backs the file up before its first change.
 */
export async function ensureGatewayProvider(
  host: OrgSignInHost,
  input: {
    readonly provider: string;
    readonly name: string;
    readonly baseUrl: string;
    readonly models: ReadonlyArray<string>;
  },
): Promise<void> {
  if (!/^https?:\/\/\S+$/i.test(input.baseUrl)) return;
  const path = modelsPath(host);
  const raw = await readJsonText(path);
  const config = parseJsonObject(path, raw);
  const providers = isObject(config.providers) ? config.providers : {};
  const entry = providers[input.provider];
  const existing = isObject(entry) ? entry : undefined;
  const existingModels: unknown[] = Array.isArray(existing?.models) ? existing.models : [];
  const fromBundles = await bundleModelEntries(host, input.provider);
  const known = new Set([
    ...fromBundles.keys(),
    ...existingModels.flatMap((model) =>
      isObject(model) && typeof model.id === "string" ? [model.id] : [],
    ),
  ]);
  const missing = [...new Set(input.models)]
    .filter((id) => MODEL_ID.test(id) && !known.has(id))
    .map((id) => ({ id }));

  const at: JSONPath = ["providers", input.provider];
  // Only the keys and model entries that change are edited, so comments in the file stay.
  const edits: JsonEdit[] = [];
  if (existing === undefined) {
    if (missing.length === 0) return;
    edits.push({
      path: at,
      value:
        fromBundles.size === 0
          ? {
              name: input.name,
              baseUrl: input.baseUrl,
              api: "openai-completions",
              authHeader: true,
              models: missing,
            }
          : { models: missing },
    });
  } else {
    if (existing.baseUrl !== input.baseUrl) {
      edits.push({ path: [...at, "baseUrl"], value: input.baseUrl });
    }
    if (missing.length > 0 && !Array.isArray(existing.models)) {
      edits.push({ path: [...at, "models"], value: missing });
    } else {
      missing.forEach((model, offset) =>
        edits.push({
          path: [...at, "models", existingModels.length + offset],
          value: model,
          insert: true,
        }),
      );
    }
    if (edits.length === 0) return;
  }
  await backUpModelsOnce(host, path, config);
  await writePrivateJsonEdits(path, raw, edits);
}

/**
 * exowatt: Phi sends an effort only for a `reasoning` model, and `max` only via `thinkingLevelMap`,
 * so picker models that take effort and models with a default effort get both (other map keys
 * stay). A bundle-only model is copied first, since models.json outranks bundles. Writes only on
 * a change, and reads nothing without a picker or default efforts.
 */
export async function ensureModelPickerReasoning(
  host: OrgSignInHost,
  picker: ManagedPhiModelPicker | null,
  defaultEfforts: Readonly<Record<string, PhiDefaultEffort>> = {},
): Promise<boolean> {
  const levelsBySlug = new Map<string, Record<string, string>>();
  const want = (slug: string, levels: Readonly<Record<string, string>>) =>
    levelsBySlug.set(slug, { ...levelsBySlug.get(slug), ...levels });
  for (const model of picker?.models ?? []) {
    if (model.efforts === null) continue;
    want(
      model.slug,
      Object.fromEntries(
        (picker?.efforts ?? []).flatMap((tier) => {
          const effort = model.efforts?.[tier];
          return effort === undefined ? [] : [[tier, effort] as const];
        }),
      ),
    );
  }
  for (const [slug, entry] of Object.entries(defaultEfforts)) want(slug, entry.efforts);
  if (levelsBySlug.size === 0) return false;

  const path = modelsPath(host);
  const raw = await readJsonText(path);
  const config = parseJsonObject(path, raw);
  const providers = isObject(config.providers) ? config.providers : {};
  const edits: JsonEdit[] = [];
  const wanted = new Map<string, Array<{ id: string; levels: Readonly<Record<string, string>> }>>();
  for (const [slug, levels] of levelsBySlug) {
    const slash = slug.indexOf("/");
    const provider = slug.slice(0, slash);
    if (slash <= 0 || !PROVIDER_ID.test(provider)) continue;
    wanted.set(provider, [...(wanted.get(provider) ?? []), { id: slug.slice(slash + 1), levels }]);
  }
  for (const [provider, targets] of wanted) {
    const entry = providers[provider];
    const existing = isObject(entry) ? entry : undefined;
    const fromBundles = await bundleModelEntries(host, provider);
    if (existing === undefined && fromBundles.size === 0) continue;
    const models: unknown[] = Array.isArray(existing?.models) ? existing.models : [];
    const at: JSONPath = ["providers", provider];
    const added: unknown[] = [];
    for (const target of targets) {
      const index = models.findIndex((model) => isObject(model) && model.id === target.id);
      const current = index >= 0 ? models[index] : undefined;
      if (isObject(current)) {
        // Edit the keys inside the entry, so comments around and inside it stay.
        const entryAt: JSONPath = [...at, "models", index];
        if (current.reasoning !== true)
          edits.push({ path: [...entryAt, "reasoning"], value: true });
        const levels = current.thinkingLevelMap;
        if (!isObject(levels)) {
          edits.push({ path: [...entryAt, "thinkingLevelMap"], value: target.levels });
        } else {
          for (const [tier, effort] of Object.entries(target.levels)) {
            if (levels[tier] !== effort) {
              edits.push({ path: [...entryAt, "thinkingLevelMap", tier], value: effort });
            }
          }
        }
        continue;
      }
      const base = fromBundles.get(target.id) ?? { id: target.id };
      const thinkingLevelMap = {
        ...(isObject(base.thinkingLevelMap) ? base.thinkingLevelMap : {}),
        ...target.levels,
      };
      added.push({ ...base, reasoning: true, thinkingLevelMap });
    }
    if (added.length === 0) continue;
    if (existing === undefined) edits.push({ path: at, value: { models: added } });
    else if (!Array.isArray(existing.models)) edits.push({ path: [...at, "models"], value: added });
    else {
      added.forEach((model, offset) =>
        edits.push({ path: [...at, "models", models.length + offset], value: model, insert: true }),
      );
    }
  }
  if (edits.length === 0) return false;
  await backUpModelsOnce(host, path, config);
  await writePrivateJsonEdits(path, raw, edits);
  return true;
}

/**
 * The server's default model, as phi's provider and model plus P3's model selection. The
 * server names phi's provider (`exowatt`, `sonnet`); an older server named P3's Phi instance
 * and a `provider/model` slug (`phi`, `exowatt/sonnet`).
 */
export function resolveDefaultModel(defaults: {
  readonly provider: string;
  readonly model: string;
}) {
  const slash = defaults.model.indexOf("/");
  if (slash > 0) {
    return {
      phi: { provider: defaults.model.slice(0, slash), model: defaults.model.slice(slash + 1) },
      p3: { instanceId: defaults.provider, model: defaults.model },
    };
  }
  return {
    phi: { provider: defaults.provider, model: defaults.model },
    p3: { instanceId: "phi", model: `${defaults.provider}/${defaults.model}` },
  };
}

/**
 * Set phi's own default model when the person has neither a default provider nor model, or still
 * has `previous`, the organization default sign-in wrote before. phi's CLI shares the file, so a
 * default the person set themselves stays.
 */
export async function ensurePhiDefaultModel(
  host: OrgSignInHost,
  { provider, model }: { readonly provider: string; readonly model: string },
  previous: { readonly provider: string; readonly model: string } | null,
): Promise<void> {
  if (!PROVIDER_ID.test(provider) || !MODEL_ID.test(model)) return;
  const path = settingsPath(host);
  const raw = await readJsonText(path);
  const settings = parseJsonObject(path, raw);
  const unset = settings.defaultProvider === undefined && settings.defaultModel === undefined;
  const ours =
    previous !== null &&
    settings.defaultProvider === previous.provider &&
    settings.defaultModel === previous.model;
  if (!unset && !ours) return;
  if (settings.defaultProvider === provider && settings.defaultModel === model) return;
  await writePrivateJsonEdits(path, raw, [
    { path: ["defaultProvider"], value: provider },
    { path: ["defaultModel"], value: model },
  ]);
}

/**
 * Log phi in to the hub with the sign-in token, unless the person already logged phi in
 * themselves. Returns whether it wrote `hub.json`, so sign-out removes only what it wrote.
 */
export async function ensureHubLogin(
  host: OrgSignInHost,
  input: {
    readonly hubUrl: string;
    readonly token: string;
    readonly handle: string | null;
    readonly email: string;
  },
): Promise<boolean> {
  const path = hubConfigPath(host);
  const existing = await readJsonObject(path);
  const existingToken = typeof existing.token === "string" ? existing.token : undefined;
  if (existingToken !== undefined && existingToken !== input.token) return false;
  await writePrivateJson(path, {
    url: input.hubUrl,
    token: input.token,
    ...(input.handle ? { handle: input.handle } : {}),
    email: input.email,
  });
  return true;
}

export async function removeHubLogin(host: OrgSignInHost, token: string): Promise<void> {
  const path = hubConfigPath(host);
  const existing = await readJsonObject(path);
  if (existing.token === token) await NodeFSP.rm(path, { force: true });
}

const bundleKey = (ref: string) => ref.replace(/@\d+$/, "");

/** Phi's `hub/state.json` is `{bundles: {...}}`; older phi wrote the bare `{"owner/slug": row}` map. */
async function installedBundles(host: OrgSignInHost): Promise<ReadonlySet<string>> {
  const state = await readJsonObject(hubStatePath(host));
  const nested = state.bundles;
  const rows =
    typeof nested === "object" && nested !== null && !Array.isArray(nested) ? nested : state;
  return new Set(Object.keys(rows).filter((key) => key.includes("/")));
}

const PHI_HUB_INSTALL_TIMEOUT_MS = 180_000;

/**
 * Install the bundles phi does not have yet with phi's own `/hub install`, which tracks them so
 * phi keeps them updated. Returns the refs that are still missing afterwards.
 */
export async function installBundles(
  host: OrgSignInHost,
  phiBinary: string,
  refs: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> {
  const valid = refs.filter((ref) => BUNDLE_REF.test(ref));
  const before = await installedBundles(host);
  for (const ref of valid) {
    if (before.has(bundleKey(ref))) continue;
    await host.run(phiBinary, ["-p", "--no-session", `/hub install ${ref}`], {
      timeoutMs: PHI_HUB_INSTALL_TIMEOUT_MS,
    });
  }
  const after = await installedBundles(host);
  return [
    ...refs.filter((ref) => !BUNDLE_REF.test(ref)),
    ...valid.filter((ref) => !after.has(bundleKey(ref))),
  ];
}

export const isValidMcpServer = (server: { readonly name: string; readonly url: string }) =>
  MCP_NAME.test(server.name) && /^https?:\/\/\S+$/i.test(server.url);

const PHI_INSTALL_TIMEOUT_MS = 600_000;

/**
 * The phi binary to run: the configured one if it starts, else the installer's
 * `~/.local/bin/phi`, else a fresh install through the installer. `onPath` is false when only
 * the absolute path works, so the caller can point P3's Phi provider at it.
 */
export async function ensurePhi(
  host: OrgSignInHost,
  configured: string | undefined,
  installScript: string | undefined,
): Promise<{ readonly binary: string; readonly onPath: boolean }> {
  const starts = async (binary: string) => {
    try {
      return (await host.run(binary, ["--version"], { timeoutMs: 30_000 })).code === 0;
    } catch {
      return false;
    }
  };
  const command = configured?.trim() || "phi";
  if (await starts(command)) return { binary: command, onPath: true };
  const installed = NodePath.join(host.home, ".local", "bin", "phi");
  if (await starts(installed)) return { binary: installed, onPath: false };
  if (installScript === undefined || host.platform === "win32") {
    throw new Error("Phi is not installed. Install it, then sign in again.");
  }
  const result = await host.run("sh", ["-c", installScript], { timeoutMs: PHI_INSTALL_TIMEOUT_MS });
  if (result.code !== 0 || !(await starts(installed))) {
    throw new Error("Could not install Phi. Check the network connection, then sign in again.");
  }
  return { binary: installed, onPath: false };
}

/** `OrgSignInHost.run` on Node: no shell, output collected, killed after `timeoutMs`. */
export function makeNodeRun(
  env: NodeJS.ProcessEnv,
  spawn: typeof NodeChildProcess.spawn = NodeChildProcess.spawn,
): OrgSignInHost["run"] {
  return (command, args, options = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(command, [...args], { env, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 60_000);
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (cause) => {
        clearTimeout(timer);
        reject(cause);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(options.input ?? "");
    });
}
