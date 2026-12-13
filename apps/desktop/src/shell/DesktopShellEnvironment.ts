import { DesktopShellEnvironmentSnapshot, ShellEnvironmentPatch } from "@t3tools/contracts";
import {
  applyShellEnvironment,
  buildEnvironmentCaptureCommand,
  listExistingPosixCliDirs,
  listLoginShellCandidates,
  mergePathValues,
  readUserLoginShell,
  setWindowsPath,
  windowsEnvironmentValueCommand,
} from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

type EnvironmentPatch = Record<string, string>;

interface ProbeBudget {
  readonly timeout: Duration.Duration;
  // Spent on candidates until one times out; the rest get `timeout`.
  readonly slowTimeout?: Duration.Duration;
  readonly terminateGrace: Duration.Duration;
}

interface ShellEnvironmentConfig {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly budget: ProbeBudget;
}

interface WindowsProbeOptions {
  readonly loadProfile: boolean;
}

const DesktopShellEnvironmentProbe = Schema.Literals([
  "login-shell",
  "launchctl-path",
  "powershell-profile",
  "powershell-no-profile",
]);
type DesktopShellEnvironmentProbe = typeof DesktopShellEnvironmentProbe.Type;

const desktopShellEnvironmentCommandFields = {
  probe: DesktopShellEnvironmentProbe,
  executable: Schema.String,
  argumentCount: Schema.Number,
};

export class DesktopShellEnvironmentCommandError extends Schema.TaggedError<DesktopShellEnvironmentCommandError>()(
  "DesktopShellEnvironmentCommandError",
  {
    ...desktopShellEnvironmentCommandFields,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop shell environment ${this.probe} probe (${this.executable}) failed.`;
  }
}

export class DesktopShellEnvironmentCommandTimeoutError extends Schema.TaggedError<DesktopShellEnvironmentCommandTimeoutError>()(
  "DesktopShellEnvironmentCommandTimeoutError",
  {
    ...desktopShellEnvironmentCommandFields,
    timeoutMs: Schema.Number,
  },
) {
  override get message(): string {
    return `Desktop shell environment ${this.probe} probe (${this.executable}) timed out after ${this.timeoutMs}ms.`;
  }
}

export class DesktopShellEnvironment extends Context.Service<
  DesktopShellEnvironment,
  {
    // Desktop owns discovery, including on cache misses; the backend receives updates over fd4.
    readonly installIntoProcess: Effect.Effect<boolean>;
    readonly awaitDiscovery: Effect.Effect<boolean>;
    /** Whether the user's own login shell, not a fallback, gave the PATH a new terminal gets. */
    readonly awaitUserShellDiscovery: Effect.Effect<boolean>;
    /** Whether discovery has settled (the user's shell answered or retries ran out), without waiting. */
    readonly discoveryFinished: Effect.Effect<boolean>;
    readonly updates: Stream.Stream<DesktopShellEnvironmentSnapshot>;
    // exowatt: the full login-shell capture for harness children; waits for discovery.
    readonly harnessEnvironment: Effect.Effect<EnvironmentPatch | undefined>;
  }
>()("@t3tools/desktop/shell/DesktopShellEnvironment") {}

const LOGIN_SHELL_ENV_NAMES = [
  "PATH",
  "ANDROID_HOME",
  "ANDROID_SDK_ROOT",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SSH_AUTH_SOCK",
  "HOMEBREW_PREFIX",
  "HOMEBREW_CELLAR",
  "HOMEBREW_REPOSITORY",
  "XDG_CONFIG_HOME",
  "XDG_CURRENT_DESKTOP",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_SESSION_DESKTOP",
  "XDG_SESSION_TYPE",
  "WAYLAND_DISPLAY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "T3CODE_TELEMETRY_ENABLED",
  "DO_NOT_TRACK",
  "T3CODE_FEATURE_FLAGS",
  "T3CODE_RELEASE_BASE_URL",
  "__MISE_DIFF",
  "JAVA_HOME",
  "PNPM_HOME",
  "AZURE_CONFIG_DIR",
  "GH_CONFIG_DIR",
  "GLAB_CONFIG_DIR",
] as const;
const WINDOWS_PROFILE_ENV_NAMES = [
  "PATH",
  "FNM_DIR",
  "FNM_MULTISHELL_PATH",
  "T3CODE_TELEMETRY_ENABLED",
  "DO_NOT_TRACK",
] as const;
const LOCALE_ENV_NAMES = ["LANG", "LC_ALL", "LC_CTYPE"] as const;
const ANDROID_SDK_ENV_NAMES = ["ANDROID_HOME", "ANDROID_SDK_ROOT"] as const;
const FALLBACK_LC_CTYPE = "en_US.UTF-8";
const WINDOWS_SHELL_CANDIDATES = ["pwsh.exe", "powershell.exe"] as const;
const LOGIN_SHELL_TIMEOUT = Duration.seconds(5);
// A profile can be slow only while the machine boots; one longer wait covers it.
const SLOW_LOGIN_SHELL_TIMEOUT = Duration.seconds(20);
const LAUNCHCTL_TIMEOUT = Duration.seconds(2);
const PROCESS_TERMINATE_GRACE = Duration.seconds(1);
const STARTUP_PROBE: ProbeBudget = {
  timeout: LOGIN_SHELL_TIMEOUT,
  slowTimeout: SLOW_LOGIN_SHELL_TIMEOUT,
  terminateGrace: PROCESS_TERMINATE_GRACE,
};
// Retries block nothing, so they outlast pyenv's 60 s wait on its rehash lock, and SIGTERM gets
// time to run the exit trap that releases it. A SIGKILL leaves the lock for two minutes.
const RETRY_PROBE: ProbeBudget = {
  timeout: Duration.minutes(2),
  terminateGrace: Duration.seconds(10),
};
// A Mac asleep at launch fails the first probe on wake, and nothing else would probe again.
const DISCOVERY_RETRY_DELAY = Duration.seconds(30);
const DISCOVERY_RETRIES = 10;

const trimNonEmpty = (value: string | null | undefined): Option.Option<string> =>
  Option.fromNullishOr(value).pipe(
    Option.map((entry) => entry.trim()),
    Option.filter((entry) => entry.length > 0),
  );

// POSIX directory names may begin or end with whitespace; mergePathValues trims only on Windows.
const nonEmptyPath = (value: string | null | undefined): Option.Option<string> =>
  Option.fromNullishOr(value).pipe(Option.filter((entry) => entry.length > 0));

const readEnvPath = (env: NodeJS.ProcessEnv): Option.Option<string> =>
  nonEmptyPath(env.PATH ?? env.Path ?? env.path);

const normalizeRuntimeDir = (value: string): string => value.replace(/\/+$/u, "");

const linuxRuntimeDirCandidates = (
  env: NodeJS.ProcessEnv,
  uid: number | undefined,
): ReadonlyArray<string> => {
  const candidates: string[] = [];
  const fromEnv = trimNonEmpty(env.XDG_RUNTIME_DIR);
  if (Option.isSome(fromEnv)) {
    candidates.push(normalizeRuntimeDir(fromEnv.value));
  }
  if (uid !== undefined) {
    candidates.push(`/run/user/${uid}`);
  }
  return candidates.filter((candidate) => candidate.length > 0);
};

const mergePaths = (
  platform: NodeJS.Platform,
  values: ReadonlyArray<Option.Option<string>>,
): Option.Option<string> =>
  Option.fromNullishOr(
    values.reduce<string | undefined>(
      (merged, value) => mergePathValues(merged, Option.getOrUndefined(value), platform),
      undefined,
    ),
  );

const knownWindowsCliDirs = (env: NodeJS.ProcessEnv): ReadonlyArray<string> => [
  ...trimNonEmpty(env.APPDATA).pipe(
    Option.match({
      onNone: () => [],
      onSome: (value) => [`${value}\\npm`],
    }),
  ),
  ...trimNonEmpty(env.LOCALAPPDATA).pipe(
    Option.match({
      onNone: () => [],
      onSome: (value) => [`${value}\\Programs\\nodejs`, `${value}\\Volta\\bin`, `${value}\\pnpm`],
    }),
  ),
  ...trimNonEmpty(env.USERPROFILE).pipe(
    Option.match({
      onNone: () => [],
      onSome: (value) => [`${value}\\.local\\bin`, `${value}\\.bun\\bin`, `${value}\\scoop\\shims`],
    }),
  ),
];

const startMarker = (name: string) => `__T3CODE_ENV_${name}_START__`;
const endMarker = (name: string) => `__T3CODE_ENV_${name}_END__`;
const FULL_ENV_START_MARKER = "__T3CODE_FULL_ENV_START__";
const FULL_ENV_END_MARKER = "__T3CODE_FULL_ENV_END__";
const ENVIRONMENT_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;

const executableName = (command: string): string => command.split(/[\\/]/u).at(-1) ?? command;

const logShellEnvironmentCommandError = (
  error: DesktopShellEnvironmentCommandError | DesktopShellEnvironmentCommandTimeoutError,
) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      component: "desktop-shell-environment",
      error,
    }),
  );

// exowatt: nushell has no `env -0`, so it gets only the allowlisted names.
const isNushell = (shell: string): boolean => executableName(shell).toLowerCase().startsWith("nu");

// exowatt: after upstream's allowlist capture, POSIX shells also dump the whole
// login environment (`env -0`) for harness children (Phi/MCP credentials).
const captureLoginShellEnvironmentCommand = (shell: string, names: ReadonlyArray<string>) =>
  isNushell(shell)
    ? buildEnvironmentCaptureCommand(shell, names)
    : [
        ...(names.length > 0 ? [buildEnvironmentCaptureCommand(shell, names)] : []),
        `printf '\\0%s\\0' '${FULL_ENV_START_MARKER}'`,
        "env -0",
        `printf '\\0%s\\0' '${FULL_ENV_END_MARKER}'`,
      ].join("; ");

const captureWindowsEnvironmentCommand = (names: ReadonlyArray<string>) =>
  [
    "$ErrorActionPreference = 'Stop'",
    // Redirected PowerShell output uses the console code page, which mangles non-ASCII paths.
    "try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}",
    ...names.flatMap((name) => {
      return [
        `Write-Output '${startMarker(name)}'`,
        windowsEnvironmentValueCommand(name),
        "if ($null -ne $value -and $value.Length -gt 0) { Write-Output $value }",
        `Write-Output '${endMarker(name)}'`,
      ];
    }),
  ].join("; ");

const extractEnvironment = (output: string, names: ReadonlyArray<string>): EnvironmentPatch => {
  const environment: EnvironmentPatch = {};

  for (const name of names) {
    const start = output.indexOf(startMarker(name));
    if (start === -1) continue;

    const valueStart = start + startMarker(name).length;
    const endLine = new RegExp(`\\r?\\n${endMarker(name)}(?=\\r?\\n|$)`, "g");
    endLine.lastIndex = valueStart;
    const endMatch = endLine.exec(output);
    if (endMatch === null) continue;

    const value = output.slice(valueStart, endMatch.index).replace(/^\r?\n/, "");
    if (value.length > 0) {
      environment[name] = value;
    }
  }

  return environment;
};

export const parseNullSeparatedEnvironment = (output: string): EnvironmentPatch => {
  const environment: EnvironmentPatch = {};

  for (const entry of output.split("\0")) {
    const separator = entry.indexOf("=");
    if (separator <= 0) continue;

    const name = entry.slice(0, separator);
    if (!ENVIRONMENT_NAME_PATTERN.test(name)) continue;
    environment[name] = entry.slice(separator + 1);
  }

  return environment;
};

const extractFullEnvironment = (output: string): EnvironmentPatch => {
  const startBoundary = `\0${FULL_ENV_START_MARKER}\0`;
  const endBoundary = `\0${FULL_ENV_END_MARKER}\0`;
  const start = output.indexOf(startBoundary);
  if (start === -1) return {};
  const valueStart = start + startBoundary.length;
  const end = output.indexOf(endBoundary, valueStart);
  return end === -1 ? {} : parseNullSeparatedEnvironment(output.slice(valueStart, end));
};

const runCommandOutput = Effect.fn("desktop.shellEnvironment.runCommandOutput")(function* (input: {
  readonly probe: DesktopShellEnvironmentProbe;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly timeout: Duration.Duration;
  readonly terminateGrace?: Duration.Duration;
  readonly shell?: boolean;
}): Effect.fn.Return<
  string,
  DesktopShellEnvironmentCommandError | DesktopShellEnvironmentCommandTimeoutError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fiber = yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(input.command, input.args, {
          shell: input.shell ?? false,
          env: input.env,
          extendEnv: false,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
          killSignal: "SIGTERM",
          forceKillAfter: input.terminateGrace ?? PROCESS_TERMINATE_GRACE,
        }),
      );
      return yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode], {
        concurrency: 2,
      });
    }),
  ).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopShellEnvironmentCommandError({
          probe: input.probe,
          executable: executableName(input.command),
          argumentCount: input.args.length,
          cause,
        }),
    ),
    // A shell that cannot start yields nothing; one that ran and failed is reported to the caller.
    Effect.catchTags({
      DesktopShellEnvironmentCommandError: (error) =>
        logShellEnvironmentCommandError(error).pipe(Effect.as(["", 0] as const)),
    }),
    Effect.filterOrFail(
      ([, exitCode]) => exitCode === 0,
      ([, exitCode]) =>
        new DesktopShellEnvironmentCommandError({
          probe: input.probe,
          executable: executableName(input.command),
          argumentCount: input.args.length,
          cause: { exitCode },
        }),
    ),
    Effect.map(([stdout]) => stdout),
    Effect.forkDetach,
  );
  const output = yield* Fiber.join(fiber).pipe(
    Effect.timeoutOption(input.timeout),
    // Interrupting awaits the child's exit, which a shell stuck in the kernel never reaches.
    Effect.ensuring(Fiber.interrupt(fiber).pipe(Effect.forkDetach)),
  );
  if (Option.isSome(output)) {
    return output.value;
  }

  return yield* new DesktopShellEnvironmentCommandTimeoutError({
    probe: input.probe,
    executable: executableName(input.command),
    argumentCount: input.args.length,
    timeoutMs: Duration.toMillis(input.timeout),
  });
});

interface LoginShellEnvironmentCapture {
  readonly allowlisted: EnvironmentPatch;
  readonly full: EnvironmentPatch;
}

const EMPTY_LOGIN_SHELL_CAPTURE: LoginShellEnvironmentCapture = { allowlisted: {}, full: {} };

const orEmptyOnFailure = <R>(
  effect: Effect.Effect<
    string,
    DesktopShellEnvironmentCommandError | DesktopShellEnvironmentCommandTimeoutError,
    R
  >,
): Effect.Effect<string, never, R> =>
  effect.pipe(
    Effect.catchTags({
      DesktopShellEnvironmentCommandError: (error) =>
        logShellEnvironmentCommandError(error).pipe(Effect.as("")),
      DesktopShellEnvironmentCommandTimeoutError: (error) =>
        logShellEnvironmentCommandError(error).pipe(Effect.as("")),
    }),
  );

const readLoginShellEnvironment = (
  shell: string,
  names: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeout: Duration.Duration,
  terminateGrace: Duration.Duration,
): Effect.Effect<
  LoginShellEnvironmentCapture,
  DesktopShellEnvironmentCommandTimeoutError,
  ChildProcessSpawner.ChildProcessSpawner
> =>
  // exowatt: other shells capture the full environment even without allowlisted names.
  names.length === 0 && isNushell(shell)
    ? Effect.succeed(EMPTY_LOGIN_SHELL_CAPTURE)
    : runCommandOutput({
        probe: "login-shell",
        command: shell,
        args: ["-ilc", captureLoginShellEnvironmentCommand(shell, names)],
        env,
        timeout,
        terminateGrace,
      }).pipe(
        Effect.catchTags({
          DesktopShellEnvironmentCommandError: (error) =>
            logShellEnvironmentCommandError(error).pipe(Effect.as("")),
        }),
        Effect.map((output) => ({
          allowlisted: extractEnvironment(output, names),
          full: extractFullEnvironment(output),
        })),
      );

const readLaunchctlPath = (env: NodeJS.ProcessEnv) =>
  runCommandOutput({
    env,
    probe: "launchctl-path",
    command: "/bin/launchctl",
    args: ["getenv", "PATH"],
    timeout: LAUNCHCTL_TIMEOUT,
  }).pipe(orEmptyOnFailure, Effect.map(trimNonEmpty));

const readWindowsEnvironment = Effect.fn("desktop.shellEnvironment.readWindowsEnvironment")(
  function* (
    names: ReadonlyArray<string>,
    options: WindowsProbeOptions,
    env: NodeJS.ProcessEnv,
    budget: ProbeBudget,
  ): Effect.fn.Return<
    { readonly environment: EnvironmentPatch; readonly fromFallback: boolean },
    never,
    ChildProcessSpawner.ChildProcessSpawner
  > {
    if (names.length === 0) return { environment: {}, fromFallback: false };

    const args = [
      "-NoLogo",
      ...(options.loadProfile ? ([] as const) : (["-NoProfile"] as const)),
      "-NonInteractive",
      "-Command",
      captureWindowsEnvironmentCommand(names),
    ];

    // A missing pwsh fails fast. One that timed out or failed is installed, so a later shell's
    // answer is only a fallback until pwsh itself answers.
    let fromFallback = false;
    let waitedForSlowShell = false;
    for (const command of WINDOWS_SHELL_CANDIDATES) {
      const timeout = waitedForSlowShell ? budget.timeout : (budget.slowTimeout ?? budget.timeout);
      const output = yield* runCommandOutput({
        probe: options.loadProfile ? "powershell-profile" : "powershell-no-profile",
        command,
        args,
        env,
        timeout,
        terminateGrace: budget.terminateGrace,
      }).pipe(
        Effect.catchTags({
          DesktopShellEnvironmentCommandError: (error) => {
            fromFallback = true;
            return logShellEnvironmentCommandError(error).pipe(Effect.as(""));
          },
          DesktopShellEnvironmentCommandTimeoutError: (error) => {
            fromFallback = true;
            waitedForSlowShell = true;
            return logShellEnvironmentCommandError(error).pipe(Effect.as(""));
          },
        }),
      );
      const environment = extractEnvironment(output, names);
      if (Object.keys(environment).length > 0) {
        return { environment, fromFallback };
      }
    }

    return { environment: {}, fromFallback };
  },
);

const installWindowsEnvironment = Effect.fn("desktop.shellEnvironment.installWindowsEnvironment")(
  function* (
    config: ShellEnvironmentConfig,
  ): Effect.fn.Return<ShellDiscovery, never, ChildProcessSpawner.ChildProcessSpawner> {
    const [{ environment: noProfile }, { environment: profile, fromFallback }] = yield* Effect.all(
      [
        readWindowsEnvironment(["PATH"], { loadProfile: false }, config.env, config.budget),
        readWindowsEnvironment(
          WINDOWS_PROFILE_ENV_NAMES,
          { loadProfile: true },
          config.env,
          config.budget,
        ),
      ],
      { concurrency: 2 },
    );
    const mergedPath = mergePaths("win32", [
      trimNonEmpty(profile.PATH),
      trimNonEmpty(knownWindowsCliDirs(config.env).join(";")),
      trimNonEmpty(noProfile.PATH),
      readEnvPath(config.env),
    ]);

    if (Option.isSome(mergedPath)) {
      setWindowsPath(config.env, mergedPath.value);
    }
    if (!config.env.FNM_DIR && profile.FNM_DIR) {
      config.env.FNM_DIR = profile.FNM_DIR;
    }
    if (!config.env.FNM_MULTISHELL_PATH && profile.FNM_MULTISHELL_PATH) {
      config.env.FNM_MULTISHELL_PATH = profile.FNM_MULTISHELL_PATH;
    }
    for (const name of ["T3CODE_TELEMETRY_ENABLED", "DO_NOT_TRACK"] as const) {
      if (!config.env[name] && profile[name]) {
        config.env[name] = profile[name];
      }
    }
    const prepared = Boolean(noProfile.PATH && profile.PATH);
    return { prepared, fromUserShell: prepared && !fromFallback, harnessEnvironment: undefined };
  },
);

const listUserShells = (env: NodeJS.ProcessEnv): ReadonlyArray<string> =>
  [env.SHELL?.trim(), readUserLoginShell()].filter((shell): shell is string => Boolean(shell));

const installPosixEnvironment = Effect.fn("desktop.shellEnvironment.installPosixEnvironment")(
  function* (
    config: ShellEnvironmentConfig,
  ): Effect.fn.Return<
    ShellDiscovery,
    never,
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
  > {
    const fileSystem = yield* FileSystem.FileSystem;
    const shellEnvironment: EnvironmentPatch = {};
    const fullEnvironment: EnvironmentPatch = {};
    const userShells = listUserShells(config.env);

    let answeredBy: string | undefined;
    let waitedForSlowShell = false;
    for (const shell of listLoginShellCandidates(config.platform, config.env.SHELL)) {
      const { budget } = config;
      const timeout = waitedForSlowShell ? budget.timeout : (budget.slowTimeout ?? budget.timeout);
      const capture = yield* readLoginShellEnvironment(
        shell,
        LOGIN_SHELL_ENV_NAMES,
        config.env,
        timeout,
        config.budget.terminateGrace,
      ).pipe(
        Effect.catchTags({
          DesktopShellEnvironmentCommandTimeoutError: (error) => {
            waitedForSlowShell = true;
            return logShellEnvironmentCommandError(error).pipe(
              Effect.as(EMPTY_LOGIN_SHELL_CAPTURE),
            );
          },
        }),
      );
      Object.assign(shellEnvironment, capture.allowlisted);
      Object.assign(fullEnvironment, capture.full);
      if (shellEnvironment.PATH) {
        answeredBy = shell;
        break;
      }
    }

    const launchctlPath =
      config.platform === "darwin" && !shellEnvironment.PATH
        ? yield* readLaunchctlPath(config.env)
        : Option.none<string>();
    const probedPath = nonEmptyPath(shellEnvironment.PATH).pipe(Option.orElse(() => launchctlPath));
    const mergedPath = mergePaths(config.platform, [
      probedPath,
      readEnvPath(config.env),
      Option.isNone(probedPath)
        ? nonEmptyPath(listExistingPosixCliDirs(config.env, config.platform).join(":"))
        : Option.none(),
    ]);

    if (Option.isSome(mergedPath)) {
      config.env.PATH = mergedPath.value;
    }
    if (!config.env.SSH_AUTH_SOCK && shellEnvironment.SSH_AUTH_SOCK) {
      config.env.SSH_AUTH_SOCK = shellEnvironment.SSH_AUTH_SOCK;
    }

    const shellPreferredEnvNames = [
      "DBUS_SESSION_BUS_ADDRESS",
      "XDG_CURRENT_DESKTOP",
      "XDG_SESSION_DESKTOP",
      "XDG_SESSION_TYPE",
      // Forward mise's PATH delta too, or mise x can rebuild PATH into a recursive same-named wrapper.
      "__MISE_DIFF",
    ] as const;
    for (const name of shellPreferredEnvNames) {
      if (shellEnvironment[name]) {
        config.env[name] = shellEnvironment[name];
      }
    }

    for (const name of [
      "DISPLAY",
      "HOMEBREW_PREFIX",
      "HOMEBREW_CELLAR",
      "HOMEBREW_REPOSITORY",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_RUNTIME_DIR",
      "WAYLAND_DISPLAY",
      // Shell CA settings are required by Node/OpenSSL builds without bundled roots for registry TLS.
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
      "NODE_EXTRA_CA_CERTS",
      "JAVA_HOME",
      "PNPM_HOME",
      // Source-control CLIs read their login and defaults from these.
      "AZURE_CONFIG_DIR",
      "GH_CONFIG_DIR",
      "GLAB_CONFIG_DIR",
      "T3CODE_TELEMETRY_ENABLED",
      "DO_NOT_TRACK",
      "T3CODE_FEATURE_FLAGS",
      "T3CODE_RELEASE_BASE_URL",
    ] as const) {
      if (!config.env[name] && shellEnvironment[name]) {
        config.env[name] = shellEnvironment[name];
      }
    }

    // The device host picks the Android SDK from ANDROID_HOME before ANDROID_SDK_ROOT,
    // so a profile-only ANDROID_HOME must not shadow an inherited ANDROID_SDK_ROOT.
    if (ANDROID_SDK_ENV_NAMES.every((name) => Option.isNone(trimNonEmpty(config.env[name])))) {
      for (const name of ANDROID_SDK_ENV_NAMES) {
        const value = trimNonEmpty(shellEnvironment[name]);
        if (Option.isSome(value)) {
          config.env[name] = value.value;
        }
      }
    }

    // Hydrate locale variables together; inherited LC_ALL can override LANG or LC_CTYPE.
    if (
      config.platform === "darwin" &&
      LOCALE_ENV_NAMES.every((name) => Option.isNone(trimNonEmpty(config.env[name])))
    ) {
      for (const name of LOCALE_ENV_NAMES) {
        const value = trimNonEmpty(shellEnvironment[name]);
        if (Option.isSome(value)) {
          config.env[name] = value.value;
        }
      }

      // launchd lacks locale; UTF-8 LC_CTYPE fixes pbcopy's MacRoman decoding without changing C formatting or collation.
      if (LOCALE_ENV_NAMES.every((name) => Option.isNone(trimNonEmpty(config.env[name])))) {
        config.env.LC_CTYPE = FALLBACK_LC_CTYPE;
      }
    }

    if (
      config.platform === "linux" &&
      Option.isNone(trimNonEmpty(config.env.DBUS_SESSION_BUS_ADDRESS))
    ) {
      for (const runtimeDir of linuxRuntimeDirCandidates(config.env, process.getuid?.())) {
        const dbusSessionBusPath = `${runtimeDir}/bus`;
        const busExists = yield* fileSystem
          .exists(dbusSessionBusPath)
          .pipe(Effect.orElseSucceed(() => false));
        if (busExists) {
          config.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${dbusSessionBusPath}`;
          break;
        }
      }
    }

    const prepared = Option.isSome(trimNonEmpty(shellEnvironment.PATH));
    const harnessEnvironment = reconcileHarnessEnvironment(fullEnvironment, config.env);
    return {
      prepared,
      fromUserShell: prepared && answeredBy !== undefined && userShells.includes(answeredBy),
      harnessEnvironment:
        Object.keys(harnessEnvironment).length > 0 ? harnessEnvironment : undefined,
    };
  },
);

/**
 * Harness children get the raw login-shell capture with the allowlisted names replaced by
 * their reconciled desktop values (merged PATH, kept SSH_AUTH_SOCK, UTF-8 locale fallback),
 * so a phi found only through the launcher PATH still resolves.
 */
export const reconcileHarnessEnvironment = (
  fullEnvironment: EnvironmentPatch,
  reconciled: NodeJS.ProcessEnv,
): EnvironmentPatch => {
  if (Object.keys(fullEnvironment).length === 0) return fullEnvironment;
  const result: EnvironmentPatch = { ...fullEnvironment };
  for (const name of [...LOGIN_SHELL_ENV_NAMES, "LC_CTYPE"]) {
    const value = reconciled[name];
    if (value !== undefined && value !== "") result[name] = value;
  }
  return result;
};

/** `fromUserShell` is false when only a fallback shell answered, whose PATH can miss folders. */
interface ShellDiscovery {
  readonly prepared: boolean;
  readonly fromUserShell: boolean;
  /** exowatt: the full login-shell capture handed to harness children (MCP credentials). */
  readonly harnessEnvironment: EnvironmentPatch | undefined;
}

const installShellEnvironment = (
  config: ShellEnvironmentConfig,
): Effect.Effect<
  ShellDiscovery,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
> => {
  if (config.platform === "win32") {
    return installWindowsEnvironment(config);
  }
  if (config.platform === "darwin" || config.platform === "linux") {
    return installPosixEnvironment(config);
  }
  return Effect.succeed({ prepared: false, fromUserShell: false, harnessEnvironment: undefined });
};

const ShellEnvironmentCache = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    key: Schema.String,
    environment: ShellEnvironmentPatch,
    // Written while only a fallback shell answered, so a later fallback answer may replace it.
    fromFallback: Schema.optionalKey(Schema.Literal(true)),
    // Written from the user's own shell. A cache with neither marker predates both and may be either.
    fromUserShell: Schema.optionalKey(Schema.Literal(true)),
  }),
);
const encodeCacheKey = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeCache = Schema.decodeUnknownEffect(ShellEnvironmentCache);
const encodeCache = Schema.encodeEffect(ShellEnvironmentCache);
const CACHED_ENV_NAMES = [
  "PATH",
  "__MISE_DIFF",
  "HOMEBREW_PREFIX",
  "HOMEBREW_CELLAR",
  "HOMEBREW_REPOSITORY",
  "JAVA_HOME",
  "PNPM_HOME",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "T3CODE_TELEMETRY_ENABLED",
  "DO_NOT_TRACK",
  // The server reads its flags once at start, before discovery can finish.
  "T3CODE_FEATURE_FLAGS",
] as const;

// A fallback's PATH replaces an untrusted cached PATH together with the mise metadata describing it.
const PATH_ENV_NAMES: ReadonlyArray<string> = ["PATH", "__MISE_DIFF"];

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scope = yield* Scope.Scope;
  const env = process.env;
  const isLinuxAppImage =
    environment.platform === "linux" && (env.APPIMAGE !== undefined || env.APPDIR !== undefined);
  const appDir = env.APPDIR?.replace(/\/+$/u, "");
  const stripAppImagePaths = (target: NodeJS.ProcessEnv) => {
    if (!isLinuxAppImage || target.PATH === undefined) return;
    // Cached PATHs can outlive the AppImage mount that originally contributed them.
    const kept = target.PATH.split(":").filter(
      (entry) =>
        !(appDir && (entry === appDir || entry.startsWith(`${appDir}/`))) &&
        !/^\/tmp\/\.mount_T3-[^/]+(?:\/|$)/u.test(entry),
    );
    if (kept.length > 0) target.PATH = kept.join(":");
    else delete target.PATH;
  };
  stripAppImagePaths(env);
  const inherited = { ...env };
  const key = encodeCacheKey([
    environment.platform,
    environment.homeDirectory,
    inherited.SHELL ?? "",
    inherited.ZDOTDIR ?? "",
  ]);
  const cachePath = path.join(environment.stateDir, "shell-environment-cache.json");
  const changes = yield* PubSub.unbounded<DesktopShellEnvironmentSnapshot>();
  const latest = yield* Ref.make<Option.Option<DesktopShellEnvironmentSnapshot>>(Option.none());
  // exowatt: holds the harness capture too, which is never persisted to the cache file.
  const discovered = yield* Deferred.make<ShellDiscovery>();
  const settledDiscovery = yield* Deferred.make<void>();
  // The last environment from the user's own shell (or a cache of it), which a fallback must not erase.
  // `pathTrusted` is false for an unmarked older cache whose PATH a fallback may have written.
  const trusted = yield* Ref.make<
    Option.Option<{ readonly patch: ShellEnvironmentPatch; readonly pathTrusted: boolean }>
  >(Option.none());
  const publish = Effect.fn("desktop.shellEnvironment.publish")(function* (
    patch: ShellEnvironmentPatch,
    discovered = false,
  ) {
    applyShellEnvironment(env, patch, environment.platform);
    const message: DesktopShellEnvironmentSnapshot = {
      version: 1,
      type: "shellEnvironment",
      discovered,
      platform: environment.platform,
      environment: patch,
    };
    yield* Ref.set(latest, Option.some(message));
    yield* PubSub.publish(changes, message);
  });
  // A fallback shell's PATH can miss folders the user's own shell adds, so keep asking that shell.
  const awaitsUserShell = environment.platform === "win32" || listUserShells(inherited).length > 0;
  const settled = ({ prepared, fromUserShell }: ShellDiscovery) =>
    fromUserShell || (prepared && !awaitsUserShell);
  const probe = Effect.fn("desktop.shellEnvironment.refresh")(
    function* (budget: ProbeBudget) {
      // Refresh from the inherited baseline so removed cached paths and values do not survive.
      const fresh = { ...inherited };
      const discovery = yield* installShellEnvironment({
        env: fresh,
        platform: environment.platform,
        budget,
      });
      const { prepared } = discovery;
      const final = settled(discovery);
      stripAppImagePaths(fresh);
      const patch: ShellEnvironmentPatch = Object.fromEntries(
        Object.keys(ShellEnvironmentPatch.fields).map((name) => [name, fresh[name] ?? null]),
      );
      const kept = final ? Option.none() : yield* Ref.get(trusted);
      if (final) yield* Ref.set(trusted, Option.some({ patch, pathTrusted: true }));
      let next = patch;
      if (Option.isSome(kept) && prepared) {
        // A fallback only adds to the trusted result: its PATH folders and values that one lacks.
        const { pathTrusted } = kept.value;
        const keptValues = Object.entries(kept.value.patch).filter(
          ([name, value]) => value != null && (pathTrusted || !PATH_ENV_NAMES.includes(name)),
        );
        const path = mergePaths(environment.platform, [
          pathTrusted ? nonEmptyPath(kept.value.patch.PATH) : Option.none(),
          nonEmptyPath(patch.PATH),
        ]);
        next = {
          ...patch,
          ...Object.fromEntries(keptValues),
          ...(Option.isSome(path) ? { PATH: path.value } : {}),
        };
        yield* publish(next, prepared);
      } else if (prepared || Option.isNone(yield* Ref.get(latest))) {
        yield* publish(patch, prepared);
      }
      if (prepared && (Option.isNone(kept) || !kept.value.pathTrusted)) {
        const cached = Object.fromEntries(
          CACHED_ENV_NAMES.flatMap((name) => {
            const value = next[name];
            return value ? [[name, value]] : [];
          }),
        );
        // An older cache's other values stay unmarked, so they survive until the user's shell answers.
        const marker = discovery.fromUserShell
          ? { fromUserShell: true as const }
          : Option.isSome(kept)
            ? {}
            : { fromFallback: true as const };
        const persist = Effect.gen(function* () {
          const encoded = yield* encodeCache({
            version: 1,
            key,
            environment: cached,
            ...marker,
          });
          yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
          yield* fileSystem.writeFileString(cachePath + ".tmp", encoded, { mode: 0o600 });
          yield* fileSystem.rename(cachePath + ".tmp", cachePath);
        });
        yield* persist.pipe(
          Effect.catch(() => Effect.logWarning("Could not cache shell environment")),
        );
      }
      return discovery;
    },
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );
  const refresh = probe(STARTUP_PROBE).pipe(
    Effect.onExit((exit) => Deferred.done(discovered, exit)),
    Effect.flatMap((discovery) =>
      settled(discovery)
        ? Effect.void
        : Effect.sleep(DISCOVERY_RETRY_DELAY).pipe(
            Effect.andThen(
              probe(RETRY_PROBE).pipe(
                Effect.repeat({
                  until: settled,
                  schedule: Schedule.spaced(DISCOVERY_RETRY_DELAY),
                  times: DISCOVERY_RETRIES - 1,
                }),
              ),
            ),
          ),
    ),
    Effect.onExit(() => Deferred.succeed(settledDiscovery, undefined)),
  );
  const installIntoProcess = yield* Effect.cached(
    Effect.gen(function* () {
      const cache = yield* fileSystem
        .readFileString(cachePath)
        .pipe(Effect.flatMap(decodeCache), Effect.option);
      if (Option.isSome(cache) && cache.value.key === key) {
        const cached = Object.fromEntries(
          CACHED_ENV_NAMES.flatMap((name) => {
            const value = cache.value.environment[name];
            // mise's metadata must describe the cached PATH entries restored alongside it.
            if (name !== "PATH" && name !== "__MISE_DIFF" && inherited[name] !== undefined)
              return [];
            return typeof value === "string" ? [[name, value]] : [];
          }),
        );
        stripAppImagePaths(cached);
        const baseline = { ...inherited };
        const cachedPath = cached.PATH;
        if (cachedPath) {
          cached.PATH = Option.getOrElse(
            mergePaths(environment.platform, [Option.some(cachedPath), readEnvPath(inherited)]),
            () => cachedPath,
          );
        }
        applyShellEnvironment(baseline, cached, environment.platform);
        const restored: ShellEnvironmentPatch = Object.fromEntries(
          Object.keys(ShellEnvironmentPatch.fields).map((name) => [name, baseline[name] ?? null]),
        );
        if (!cache.value.fromFallback) {
          // An older unmarked cache may hold a fallback shell's PATH, which a later fallback
          // answer must be able to replace.
          const pathTrusted = Boolean(cache.value.fromUserShell);
          yield* Ref.set(trusted, Option.some({ patch: restored, pathTrusted }));
        }
        yield* publish(restored);
      }
      yield* Effect.forkIn(refresh, scope);
      return true;
    }).pipe(Effect.withSpan("desktop.shellEnvironment.installIntoProcess")),
  );
  const updates = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(changes);
      const snapshot = yield* Ref.get(latest);
      return Stream.concat(
        Option.isSome(snapshot) ? Stream.make(snapshot.value) : Stream.empty,
        Stream.fromSubscription(subscription),
      );
    }),
  );
  return DesktopShellEnvironment.of({
    installIntoProcess,
    awaitDiscovery: installIntoProcess.pipe(
      Effect.andThen(Deferred.await(discovered)),
      Effect.map(({ prepared }) => prepared),
    ),
    awaitUserShellDiscovery: installIntoProcess.pipe(
      Effect.andThen(Deferred.await(discovered)),
      Effect.map(({ fromUserShell }) => fromUserShell),
    ),
    discoveryFinished: Deferred.isDone(settledDiscovery),
    updates,
    // The backend bootstrap waits for this; the window does not.
    harnessEnvironment: installIntoProcess.pipe(
      Effect.andThen(Deferred.await(discovered)),
      Effect.map(({ harnessEnvironment }) =>
        harnessEnvironment === undefined ? undefined : { ...harnessEnvironment },
      ),
    ),
  });
});

export const layer = Layer.effect(DesktopShellEnvironment, make);
