// Exowatt distro: make SSH remotes run the P3 server build (with Phi) instead
// of upstream `t3@<version>` from npm.
//
// Upstream's remote runner (see REMOTE_RUNNER_SCRIPT in tunnel.ts) prefers a
// `t3` binary on PATH and otherwise `npx t3@<desktop version>`. Both resolve to
// stock T3 Code, which has no Phi adapter. The P3 repository is private, so the
// remote cannot fetch a release asset either. Instead the desktop ships its own
// server tarball (scripts/lib/exowatt-remote-server-package.ts), streams it over
// the SSH session, installs it under ~/.t3/p3-server/versions/<version>, and
// points the upstream runner at that entry via `nodeScriptPath`.
import {
  EXOWATT_STOCK_REMOTE_SERVER_CODE,
  ExowattRemoteStockServerStopResultSchema,
  type DesktopSshEnvironmentTarget,
  type ExowattRemoteStockServerStopResult,
} from "@t3tools/contracts";
import { extractJsonObject, fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/unstable/process";

import type { SshAuthOptions } from "./auth.ts";
import { runSshCommand } from "./command.ts";
import { SshCommandError, SshInvalidTargetError, SshLaunchError } from "./errors.ts";
import {
  buildRemoteNodeEnvScript,
  type RemoteT3RunnerOptions,
  type SshPrepareRemoteRunner,
} from "./tunnel.ts";

const PROBE_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
// Native dependencies (node-pty) may compile from source on the remote.
const INSTALL_TIMEOUT_MS = 10 * 60_000;

const SAFE_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;

/** Remote layout, relative to `$HOME`. */
export const EXOWATT_REMOTE_SERVER_ROOT = ".t3/p3-server";
export const EXOWATT_REMOTE_SERVER_INSTALL_SENTINEL = ".install-complete";

/** Markers that identify a running server as a P3 build (see decide below). */
export const EXOWATT_SERVER_COMMAND_MARKERS = [`/${EXOWATT_REMOTE_SERVER_ROOT}/`, "-exowatt."];

export interface ExowattRemoteServerPackageSource {
  readonly version: string;
  readonly sha256: string;
  readonly archiveName: string;
  readonly read: Effect.Effect<Uint8Array, SshLaunchError>;
}

const RemoteProbeResult = Schema.Struct({
  node: Schema.Boolean,
  nodeVersion: Schema.optional(Schema.String),
  home: Schema.optional(Schema.String),
  installed: Schema.optional(Schema.Boolean),
  entryPath: Schema.optional(Schema.String),
  phiPath: Schema.optional(Schema.String),
  phiVersion: Schema.optional(Schema.String),
  externalServer: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        pid: Schema.Number,
        port: Schema.optional(Schema.Number),
        command: Schema.String,
        managed: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
});
export type ExowattRemoteProbeResult = typeof RemoteProbeResult.Type;

const RemoteInstallResult = Schema.Struct({
  installed: Schema.Boolean,
  entryPath: Schema.String,
});

const decodeProbeResult = Schema.decodeEffect(fromLenientJson(RemoteProbeResult));
const decodeInstallResult = Schema.decodeEffect(fromLenientJson(RemoteInstallResult));

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function applyPlaceholders(template: string, replacements: Readonly<Record<string, string>>) {
  let result = template;
  for (const [token, value] of Object.entries(replacements)) {
    result = result.replaceAll(`@@${token}@@`, value);
  }
  return result;
}

function describeTarget(target: DesktopSshEnvironmentTarget): string {
  const destination = target.alias.trim() || target.hostname.trim();
  return target.username ? `${target.username}@${destination}` : destination;
}

// Runs under the remote's `node`; prints one JSON line describing the host.
const REMOTE_PROBE_NODE_SCRIPT = `const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const version = process.argv[2] || "";
const sha256 = process.argv[3] || "";
const home = os.homedir();
const versionDir = path.join(home, ${JSON.stringify(EXOWATT_REMOTE_SERVER_ROOT)}, "versions", version);
const entryPath = path.join(versionDir, "node_modules", "t3", "dist", "bin.mjs");
function run(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10000,
    }).trim();
  } catch {
    return "";
  }
}
let installed = false;
try {
  installed =
    fs.existsSync(entryPath) &&
    fs.readFileSync(path.join(versionDir, ${JSON.stringify(EXOWATT_REMOTE_SERVER_INSTALL_SENTINEL)}), "utf8").trim() === sha256;
} catch {}
const phiPath = run("sh", ["-c", "command -v phi"]);
const phiVersion = phiPath ? run(phiPath, ["--version"]).split(/\\r?\\n/)[0] : "";
let externalServer = null;
try {
  const runtime = JSON.parse(
    fs.readFileSync(path.join(home, ".t3", "userdata", "server-runtime.json"), "utf8"),
  );
  const pid = Number(runtime.pid);
  if (Number.isInteger(pid) && pid > 0) {
    process.kill(pid, 0);
    let command = "";
    try {
      command = fs.readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\\0").join(" ").trim();
    } catch {}
    if (!command) command = run("ps", ["-o", "args=", "-p", String(pid)]);
    // A server launched by a desktop's own ssh-launch state dir is "managed":
    // upstream's launch script restarts it when the runner changes, so it is
    // not a conflicting external service.
    let managed = false;
    const launchRoot = path.join(home, ".t3", "ssh-launch");
    try {
      for (const entry of fs.readdirSync(launchRoot)) {
        try {
          const statePid = Number(fs.readFileSync(path.join(launchRoot, entry, "pid"), "utf8").trim());
          let kind = "";
          try {
            kind = fs.readFileSync(path.join(launchRoot, entry, "managed"), "utf8").trim();
          } catch {}
          if (statePid === pid && kind !== "external") managed = true;
        } catch {}
      }
    } catch {}
    const port = Number(runtime.port);
    externalServer = Number.isInteger(port) ? { pid, port, command, managed } : { pid, command, managed };
  }
} catch {}
process.stdout.write(
  JSON.stringify({
    node: true,
    nodeVersion: process.versions.node,
    home,
    installed,
    entryPath,
    phiPath,
    phiVersion,
    externalServer,
  }) + "\\n",
);
`;

export const EXOWATT_REMOTE_PROBE_SCRIPT = `set -eu
@@T3_NODE_ENV_SCRIPT@@
ensure_remote_node_path || true
if ! command -v node >/dev/null 2>&1; then
  printf '{"node":false}\\n'
  exit 0
fi
node - @@P3_VERSION@@ @@P3_SHA256@@ <<'NODE'
@@P3_PROBE_NODE_SCRIPT@@
NODE
`;

// Runs with the tarball on stdin; the login shell is not needed here.
export const EXOWATT_REMOTE_UPLOAD_SCRIPT = `set -eu
INCOMING="$HOME/@@P3_ROOT@@/incoming"
mkdir -p "$INCOMING"
cat >"$INCOMING/@@P3_ARCHIVE@@.part"
mv -f "$INCOMING/@@P3_ARCHIVE@@.part" "$INCOMING/@@P3_ARCHIVE@@"
`;

export const EXOWATT_REMOTE_INSTALL_SCRIPT = `set -eu
@@T3_NODE_ENV_SCRIPT@@
if ! ensure_remote_node_path; then
  printf 'Remote host is missing node on PATH. Install Node or configure a supported version manager for non-interactive shells.\\n' >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  printf 'Remote host has node but no npm on PATH; npm is required to install the P3 server package.\\n' >&2
  exit 1
fi
P3_ROOT="$HOME/@@P3_ROOT@@"
TGZ="$P3_ROOT/incoming/@@P3_ARCHIVE@@"
VERSION_DIR="$P3_ROOT/versions/@@P3_VERSION@@"
STAGING="$P3_ROOT/versions/.staging-@@P3_VERSION@@.$$"
ENTRY="node_modules/t3/dist/bin.mjs"
if [ ! -f "$TGZ" ]; then
  printf 'The P3 server package upload is missing at %s.\\n' "$TGZ" >&2
  exit 1
fi
ACTUAL_SHA256="$(node -e 'const c=require("node:crypto"),f=require("node:fs");process.stdout.write(c.createHash("sha256").update(f.readFileSync(process.argv[1])).digest("hex"))' "$TGZ")"
if [ "$ACTUAL_SHA256" != @@P3_SHA256@@ ]; then
  printf 'The uploaded P3 server package failed its checksum (expected %s, got %s).\\n' @@P3_SHA256@@ "$ACTUAL_SHA256" >&2
  rm -f "$TGZ"
  exit 1
fi
rm -rf "$STAGING"
mkdir -p "$STAGING"
if ! npm install --prefix "$STAGING" --no-fund --no-audit "$TGZ" >&2; then
  printf 'Installing the P3 server package on the remote host failed. Its native dependency (node-pty) needs a C toolchain: Debian/Ubuntu build-essential, Fedora/RHEL gcc-c++ make, macOS xcode-select --install. Fix that and reconnect.\\n' >&2
  rm -rf "$STAGING"
  exit 1
fi
if [ ! -f "$STAGING/$ENTRY" ]; then
  printf 'npm installed the P3 server package but produced no %s.\\n' "$ENTRY" >&2
  rm -rf "$STAGING"
  exit 1
fi
printf '%s\\n' @@P3_SHA256@@ >"$STAGING/@@P3_SENTINEL@@"
rm -rf "$VERSION_DIR"
mv "$STAGING" "$VERSION_DIR"
rm -f "$TGZ"
node -e 'process.stdout.write(JSON.stringify({ installed: true, entryPath: process.argv[1] }) + "\\n")' "$VERSION_DIR/$ENTRY"
`;

export function buildExowattRemoteProbeScript(input: {
  readonly version: string;
  readonly sha256: string;
  readonly runner: RemoteT3RunnerOptions | undefined;
}): string {
  return applyPlaceholders(EXOWATT_REMOTE_PROBE_SCRIPT, {
    T3_NODE_ENV_SCRIPT: buildRemoteNodeEnvScript(input.runner),
    P3_VERSION: shellSingleQuote(input.version),
    P3_SHA256: shellSingleQuote(input.sha256),
    P3_PROBE_NODE_SCRIPT: REMOTE_PROBE_NODE_SCRIPT.replace(/\n+$/u, ""),
  });
}

export function buildExowattRemoteUploadScript(input: { readonly archiveName: string }): string {
  return applyPlaceholders(EXOWATT_REMOTE_UPLOAD_SCRIPT, {
    P3_ROOT: EXOWATT_REMOTE_SERVER_ROOT,
    P3_ARCHIVE: input.archiveName,
  });
}

export function buildExowattRemoteInstallScript(input: {
  readonly version: string;
  readonly sha256: string;
  readonly archiveName: string;
  readonly runner: RemoteT3RunnerOptions | undefined;
}): string {
  return applyPlaceholders(EXOWATT_REMOTE_INSTALL_SCRIPT, {
    T3_NODE_ENV_SCRIPT: buildRemoteNodeEnvScript(input.runner),
    P3_ROOT: EXOWATT_REMOTE_SERVER_ROOT,
    P3_ARCHIVE: input.archiveName,
    P3_VERSION: input.version,
    P3_SHA256: shellSingleQuote(input.sha256),
    P3_SENTINEL: EXOWATT_REMOTE_SERVER_INSTALL_SENTINEL,
  });
}

export function isExowattServerCommand(command: string): boolean {
  return EXOWATT_SERVER_COMMAND_MARKERS.some((marker) => command.includes(marker));
}

export type ExowattRemotePreparationDecision =
  | { readonly kind: "passthrough"; readonly reason: "node-missing" }
  | { readonly kind: "fail"; readonly message: string }
  | { readonly kind: "install"; readonly entryPath: string }
  | { readonly kind: "ready"; readonly entryPath: string };

/**
 * Pure decision over the probe result. Order matters: a stock server already
 * bound to the shared ~/.t3 data directory and a missing `phi` are both
 * reported before any upload happens.
 */
export function decideExowattRemotePreparation(input: {
  readonly target: DesktopSshEnvironmentTarget;
  readonly probe: ExowattRemoteProbeResult;
}): ExowattRemotePreparationDecision {
  const host = describeTarget(input.target);
  const probe = input.probe;
  if (!probe.node) {
    // Upstream's launch script reports the missing-node case with its own guidance.
    return { kind: "passthrough", reason: "node-missing" };
  }
  const external = probe.externalServer ?? null;
  if (external !== null && external.managed !== true && !isExowattServerCommand(external.command)) {
    const where =
      external.port !== undefined && Number.isInteger(external.port)
        ? `pid ${String(external.pid)}, port ${String(external.port)}`
        : `pid ${String(external.pid)}`;
    return {
      kind: "fail",
      message:
        `Remote host ${host} is already running a stock T3 Code server (${where}) on the shared ~/.t3 data directory, so P3 Code cannot start its own server there and Phi would be unavailable. ` +
        `Stop it and reconnect: for the background service run 'systemctl --user disable --now t3code.service' on the remote, or replace it with the P3 server build. ` +
        `Running command: ${external.command || "(unknown)"} [${EXOWATT_STOCK_REMOTE_SERVER_CODE}]`,
    };
  }
  const phiPath = probe.phiPath?.trim() ?? "";
  if (phiPath.length === 0) {
    return {
      kind: "fail",
      message:
        `Remote host ${host} has no 'phi' on PATH for non-interactive login shells (checked with sh -lc 'command -v phi'). ` +
        `P3 Code's default provider needs Phi on the remote. Install it there (see docs/user/providers-phi.md, e.g. 'npm install --global @earendil-works/pi-coding-agent@0.83.0') or add its directory to PATH in ~/.profile, then reconnect.`,
    };
  }
  const entryPath = probe.entryPath?.trim() ?? "";
  if (entryPath.length === 0) {
    return {
      kind: "fail",
      message: `Remote host ${host} probe did not report where the P3 server would be installed.`,
    };
  }
  return probe.installed === true ? { kind: "ready", entryPath } : { kind: "install", entryPath };
}

const decodeRemoteJson = <A, E>(
  stdout: string,
  decode: (input: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  decode(stdout).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const jsonObject = extractJsonObject(stdout);
        if (jsonObject === stdout.trim()) return yield* Effect.fail(error);
        const exit = yield* Effect.exit(decode(jsonObject));
        return Exit.isSuccess(exit) ? exit.value : yield* Effect.fail(error);
      }),
    ),
  );

function authFields(input: SshAuthOptions) {
  return {
    ...(input.authSecret === undefined ? {} : { authSecret: input.authSecret }),
    ...(input.batchMode === undefined ? {} : { batchMode: input.batchMode }),
    ...(input.interactiveAuth === undefined ? {} : { interactiveAuth: input.interactiveAuth }),
  };
}

function targetLogFields(target: DesktopSshEnvironmentTarget) {
  return {
    alias: target.alias,
    hostname: target.hostname,
    username: target.username,
    port: target.port,
  };
}

/**
 * Builds the `prepareRemoteRunner` hook for `SshEnvironmentManager.layer`.
 * Returns the upstream runner with `nodeScriptPath` pointing at the installed
 * P3 server entry, or fails with a clear `SshLaunchError`.
 */
export function makeExowattPrepareRemoteRunner(
  source: ExowattRemoteServerPackageSource,
): SshPrepareRemoteRunner {
  return Effect.fn("ssh/exowattRemoteServer.prepare")(function* (
    target: DesktopSshEnvironmentTarget,
    runner: RemoteT3RunnerOptions | undefined,
    authOptions: SshAuthOptions,
  ): Effect.fn.Return<
    RemoteT3RunnerOptions | undefined,
    SshCommandError | SshInvalidTargetError | SshLaunchError,
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  > {
    if (!SAFE_VERSION_PATTERN.test(source.version) || !SHA256_PATTERN.test(source.sha256)) {
      return yield* new SshLaunchError({
        message: `P3 Code cannot prepare the remote host: invalid server package metadata (version '${source.version}').`,
        stdout: "",
      });
    }
    const logFields = { ...targetLogFields(target), version: source.version };
    yield* Effect.logInfo("ssh.exowatt.remoteServer.probe.start", logFields);
    const probeResult = yield* runSshCommand(target, {
      remoteCommandArgs: ["sh", "-l", "-s"],
      stdin: buildExowattRemoteProbeScript({
        version: source.version,
        sha256: source.sha256,
        runner,
      }),
      timeoutMs: PROBE_TIMEOUT_MS,
      ...authFields(authOptions),
    });
    const probe = yield* decodeRemoteJson(probeResult.stdout, decodeProbeResult).pipe(
      Effect.mapError(
        (cause) =>
          new SshLaunchError({
            message: "P3 Code could not read the remote host probe result.",
            stdout: probeResult.stdout,
            cause,
          }),
      ),
    );
    const decision = decideExowattRemotePreparation({ target, probe });
    yield* Effect.logInfo("ssh.exowatt.remoteServer.probe.result", {
      ...logFields,
      decision: decision.kind,
      nodeVersion: probe.nodeVersion ?? null,
      phiPath: probe.phiPath ?? null,
      phiVersion: probe.phiVersion ?? null,
      externalServer: probe.externalServer ?? null,
    });
    switch (decision.kind) {
      case "passthrough":
        return runner;
      case "fail":
        return yield* new SshLaunchError({ message: decision.message, stdout: probeResult.stdout });
      case "ready":
        return { ...runner, nodeScriptPath: decision.entryPath };
      case "install":
        break;
    }

    const bytes = yield* source.read;
    yield* Effect.logInfo("ssh.exowatt.remoteServer.upload.start", {
      ...logFields,
      archiveName: source.archiveName,
      bytes: bytes.byteLength,
    });
    yield* runSshCommand(target, {
      remoteCommandArgs: [
        "sh",
        "-c",
        shellSingleQuote(buildExowattRemoteUploadScript({ archiveName: source.archiveName })),
      ],
      stdin: bytes,
      timeoutMs: UPLOAD_TIMEOUT_MS,
      ...authFields(authOptions),
    });
    yield* Effect.logInfo("ssh.exowatt.remoteServer.install.start", logFields);
    const installResult = yield* runSshCommand(target, {
      remoteCommandArgs: ["sh", "-l", "-s"],
      stdin: buildExowattRemoteInstallScript({
        version: source.version,
        sha256: source.sha256,
        archiveName: source.archiveName,
        runner,
      }),
      timeoutMs: INSTALL_TIMEOUT_MS,
      ...authFields(authOptions),
    });
    const installed = yield* decodeRemoteJson(installResult.stdout, decodeInstallResult).pipe(
      Effect.mapError(
        (cause) =>
          new SshLaunchError({
            message: "P3 Code could not read the remote server install result.",
            stdout: installResult.stdout,
            cause,
          }),
      ),
    );
    yield* Effect.logInfo("ssh.exowatt.remoteServer.install.succeeded", {
      ...logFields,
      entryPath: installed.entryPath,
    });
    return { ...runner, nodeScriptPath: installed.entryPath };
  });
}

const STOP_STOCK_SERVER_TIMEOUT_MS = 30_000;

/**
 * Stops upstream's stock T3 Code server on the remote so P3 can start its own
 * on the shared ~/.t3 directory: disables the user-level background service
 * (systemd `t3code.service`, or launchd on macOS) when one is installed, then
 * signals any stray stock `t3 ... serve` process owned by this user that still
 * runs from ~/.t3/runtime (P3 servers live under ~/.t3/p3-server and are never
 * matched). The stock runtime on disk is left untouched. POSIX sh only.
 */
export const EXOWATT_REMOTE_STOP_STOCK_SERVER_SCRIPT = `set -u
SERVICE="absent"
if command -v systemctl >/dev/null 2>&1; then
  if systemctl --user cat t3code.service >/dev/null 2>&1; then
    if systemctl --user disable --now t3code.service >&2; then
      SERVICE="disabled"
    else
      printf 'systemctl --user disable --now t3code.service failed on the remote host.\\n' >&2
      exit 1
    fi
  fi
elif command -v launchctl >/dev/null 2>&1; then
  PLIST="$HOME/Library/LaunchAgents/com.t3tools.t3code.service.plist"
  if [ -f "$PLIST" ]; then
    launchctl bootout "gui/$(id -u)/com.t3tools.t3code.service" >/dev/null 2>&1 || true
    mv -f "$PLIST" "$PLIST.disabled-by-p3" && SERVICE="disabled"
  fi
else
  SERVICE="unsupported"
fi
STOPPED=""
if command -v pgrep >/dev/null 2>&1; then
  for pid in $(pgrep -u "$(id -u)" -f '/\\.t3/runtime/versions/[^ ]*/dist/bin\\.mjs serve' 2>/dev/null || true); do
    [ "$pid" = "$$" ] && continue
    if kill "$pid" 2>/dev/null; then
      STOPPED="$STOPPED\${STOPPED:+,}$pid"
    fi
  done
  [ -n "$STOPPED" ] && sleep 1
fi
printf '{"service":"%s","stoppedPids":[%s]}\\n' "$SERVICE" "$STOPPED"
`;

const decodeStopResult = Schema.decodeEffect(
  fromLenientJson(ExowattRemoteStockServerStopResultSchema),
);

/** One-click remediation for the EXOWATT_STOCK_REMOTE_SERVER_CODE connection error. */
export const stopExowattRemoteStockServer = Effect.fn("ssh/exowattRemoteServer.stopStockServer")(
  function* (
    target: DesktopSshEnvironmentTarget,
    authOptions: SshAuthOptions,
  ): Effect.fn.Return<
    ExowattRemoteStockServerStopResult,
    SshCommandError | SshInvalidTargetError | SshLaunchError,
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  > {
    yield* Effect.logInfo("ssh.exowatt.remoteServer.stopStock.start", targetLogFields(target));
    const result = yield* runSshCommand(target, {
      remoteCommandArgs: ["sh", "-s"],
      stdin: EXOWATT_REMOTE_STOP_STOCK_SERVER_SCRIPT,
      timeoutMs: STOP_STOCK_SERVER_TIMEOUT_MS,
      ...authFields(authOptions),
    });
    const decoded = yield* decodeRemoteJson(result.stdout, decodeStopResult).pipe(
      Effect.mapError(
        (cause) =>
          new SshLaunchError({
            message: `P3 Code could not read the result of stopping the stock T3 Code server on ${describeTarget(target)}.`,
            stdout: result.stdout,
            cause,
          }),
      ),
    );
    yield* Effect.logInfo("ssh.exowatt.remoteServer.stopStock.result", {
      ...targetLogFields(target),
      service: decoded.service,
      stoppedPids: decoded.stoppedPids,
    });
    return decoded;
  },
);
