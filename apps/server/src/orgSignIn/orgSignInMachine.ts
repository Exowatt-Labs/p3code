// @effect-diagnostics nodeBuiltinImport:off - org sign-in owns phi's credential files and the macOS keychain.
// @effect-diagnostics globalDate:off - Date only names backups and stamps sync times.
// @effect-diagnostics globalFetch:off - plain async boundary, driven by OrgSignInController.
// @effect-diagnostics globalTimers:off - kills a child process that outlives its timeout.
// @effect-diagnostics extendsNativeError:off - thrown and caught inside this async module only.
/**
 * What "Sign in with <organization>" does to this machine, as plain async functions so tests can
 * drive them against a temporary home: talk to the connect server, keep the gateway key in the
 * macOS keychain (phi reads it through a `!security …` ref in `auth.json`), log phi in to the
 * hub, install hub bundles with phi itself, and undo all of it on sign-out.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

// Connect server wire (snake_case, the server's convention).

const DeviceStart = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verify_url: Schema.String,
  interval: Schema.Number,
  expires_in: Schema.Number,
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

const Bootstrap = Schema.Struct({
  status: Schema.Literals(["ready", "pending_approval"]),
  message: Schema.optional(Schema.NullOr(Schema.String)),
  person: Schema.Struct({
    email: Schema.String,
    handle: Schema.optional(Schema.NullOr(Schema.String)),
    display_name: Schema.optional(Schema.NullOr(Schema.String)),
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
      }),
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
});
export type Bootstrap = typeof Bootstrap.Type;

const decodeDeviceStart = Schema.decodeUnknownSync(DeviceStart);
const decodeDevicePoll = Schema.decodeUnknownSync(DevicePoll);
const decodeBootstrap = Schema.decodeUnknownSync(Bootstrap);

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
      const parsed = JSON.parse(text) as { detail?: unknown };
      if (typeof parsed.detail === "string" && parsed.detail.length > 0) detail = parsed.detail;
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

export const fetchBootstrap = async (
  connectUrl: string,
  token: string,
  input: {
    readonly deviceId: string;
    readonly deviceName: string;
    readonly keySha256: string | null;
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

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await NodeFSP.readFile(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw cause;
  }
  if (raw.trim().length === 0) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

/** Owner-only atomic write: these files hold credentials. */
async function writePrivateJson(path: string, value: unknown): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
  const temporaryPath = `${path}.p3-${process.pid}-${Date.now()}.tmp`;
  await NodeFSP.writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await NodeFSP.chmod(temporaryPath, 0o600);
  await NodeFSP.rename(temporaryPath, path);
}

const authPath = (host: OrgSignInHost) => NodePath.join(host.phiAgentDir, "auth.json");
const hubConfigPath = (host: OrgSignInHost) => NodePath.join(host.phiAgentDir, "hub.json");
const hubStatePath = (host: OrgSignInHost) => NodePath.join(host.phiAgentDir, "hub", "state.json");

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
  const key = entryKey((await readJsonObject(authPath(host)))[provider]);
  return key !== undefined && !key.startsWith("!") && key.length > 0 ? key : null;
}

/** Whether `auth.json`'s entry for `provider` is the one sign-in wrote. */
function isOurAuthEntry(entry: unknown, provider: string, keySha256: string | null): boolean {
  const key = entryKey(entry);
  if (key === undefined) return false;
  return key === keychainKeyRef(provider) || (keySha256 !== null && sha256Hex(key) === keySha256);
}

/**
 * Store a new gateway key and point phi at it. Another key already in `auth.json` for the same
 * provider (one the person pasted themselves) is backed up next to it before it is replaced.
 */
export async function saveGatewayKey(
  host: OrgSignInHost,
  provider: string,
  key: string,
  previousKeySha256: string | null,
): Promise<void> {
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
  if (existing !== undefined && !isOurAuthEntry(existing, provider, previousKeySha256)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    await NodeFSP.copyFile(path, `${path}.bak-p3-sign-in-${stamp}`);
  }
  auth[provider] = { type: "api_key", key: usesKeychain(host) ? keychainKeyRef(provider) : key };
  await writePrivateJson(path, auth);
}

/** Make sure phi still points at the key this machine holds (someone may have edited auth.json). */
export async function repairGatewayKeyRef(
  host: OrgSignInHost,
  provider: string,
  key: string,
  keySha256: string,
): Promise<void> {
  const auth = await readJsonObject(authPath(host));
  if (isOurAuthEntry(auth[provider], provider, keySha256)) return;
  await saveGatewayKey(host, provider, key, keySha256);
}

/** Remove the key from the keychain and the entry sign-in wrote; a key the person set stays. */
export async function removeGatewayKey(
  host: OrgSignInHost,
  provider: string,
  keySha256: string | null,
): Promise<void> {
  if (usesKeychain(host)) {
    await host.run("security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", provider]);
  }
  const path = authPath(host);
  const auth = await readJsonObject(path);
  if (!isOurAuthEntry(auth[provider], provider, keySha256)) return;
  delete auth[provider];
  await writePrivateJson(path, auth);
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
