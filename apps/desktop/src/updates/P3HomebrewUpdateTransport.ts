// oxlint-disable effecttsgo/node-builtin-import -- Detached process execution and pre-service executable probes form the native updater boundary.
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as NodeBuffer from "node:buffer";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import {
  DesktopUpdateTransport,
  DesktopUpdateTransportCheckError,
  DesktopUpdateTransportDownloadError,
  DesktopUpdateTransportInstallError,
} from "./DesktopUpdateTransport.ts";

const RELEASE_REPOSITORY = "Exowatt-Labs/p3code";
const TAP_NAME = "exowatt-labs/exowatt";
const CASK_NAME = "p3-code";
const RELEASE_CACHE_TTL_MS = 6 * 60 * 60 * 1_000;
const INSTALL_RESULT_FILE_NAME = "p3-update-result.json";

type UpdateEventName =
  | "checking-for-update"
  | "update-available"
  | "update-not-available"
  | "error"
  | "update-staging-error"
  | "download-progress"
  | "update-downloaded";

interface ReleaseCache {
  readonly checkedAtMs: number;
  readonly version: string;
}

interface ExecFileResult {
  readonly stdout: string;
}

export interface P3HomebrewUpdateTransportDependencies {
  readonly now: () => number;
  readonly executableExists: (path: string) => boolean;
  readonly execFile: (
    executable: string,
    args: ReadonlyArray<string>,
    options: {
      readonly env: NodeJS.ProcessEnv;
      readonly timeout: number;
    },
  ) => Promise<ExecFileResult>;
  readonly writeFile: (path: string, contents: string, mode: number) => Promise<void>;
  readonly readFile: (path: string) => Promise<string>;
  readonly removeFile: (path: string) => Promise<void>;
  readonly makeDirectory: (path: string) => Promise<void>;
  readonly spawnDetached: (
    executable: string,
    args: ReadonlyArray<string>,
    options: { readonly env: NodeJS.ProcessEnv },
  ) => { readonly unref: () => void };
  readonly randomId: () => string;
  readonly temporaryDirectory: string;
}

const InstallResult = Schema.Struct({
  status: Schema.String,
  message: Schema.String,
});
const decodeInstallResult = Schema.decodeUnknownEffect(Schema.fromJsonString(InstallResult));

class P3UpdateResultReadError extends Schema.TaggedError<P3UpdateResultReadError>()(
  "P3UpdateResultReadError",
  { cause: Schema.Defect() },
) {}

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const defaultDependencies: P3HomebrewUpdateTransportDependencies = {
  now: Date.now,
  executableExists: (path) => {
    try {
      NodeFS.accessSync(path, NodeFS.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  execFile: async (executable, args, options) => {
    const result = await execFileAsync(executable, [...args], {
      env: options.env,
      timeout: options.timeout,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    return { stdout: String(result.stdout) };
  },
  writeFile: (path, contents, mode) => NodeFS.promises.writeFile(path, contents, { mode }),
  readFile: (path) => NodeFS.promises.readFile(path, "utf8"),
  removeFile: (path) => NodeFS.promises.unlink(path),
  makeDirectory: (path) => NodeFS.promises.mkdir(path, { recursive: true }).then(() => undefined),
  spawnDetached: (executable, args, options) => {
    const child = NodeChildProcess.spawn(executable, [...args], {
      detached: true,
      stdio: "ignore",
      env: options.env,
    });
    return { unref: () => child.unref() };
  },
  randomId: NodeCrypto.randomUUID,
  temporaryDirectory: NodeOS.tmpdir(),
};

export function resolveExecutablePath(input: {
  readonly name: "brew" | "gh";
  readonly env: NodeJS.ProcessEnv;
  readonly executableExists: (path: string) => boolean;
}): string | null {
  const fixedCandidates =
    input.name === "brew"
      ? ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"]
      : ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];
  const prefixCandidate =
    input.name === "brew" && input.env.HOMEBREW_PREFIX
      ? [`${input.env.HOMEBREW_PREFIX}/bin/brew`]
      : [];
  const pathCandidates = (input.env.PATH ?? "")
    .split(NodePath.delimiter)
    .filter(Boolean)
    .map((entry) => NodePath.join(entry, input.name));

  for (const candidate of [...prefixCandidate, ...fixedCandidates, ...pathCandidates]) {
    if (input.executableExists(candidate)) return candidate;
  }
  return null;
}

export function resolveMacAppBundlePath(appPath: string, resourcesPath: string): string | null {
  for (const candidate of [resourcesPath, appPath]) {
    const markerIndex = candidate.indexOf(".app/");
    if (markerIndex >= 0) {
      return candidate.slice(0, markerIndex + ".app".length);
    }
    if (candidate.endsWith(".app")) {
      return candidate;
    }
  }
  return null;
}

export function normalizeP3ReleaseVersion(tag: string): string | null {
  const version = tag.trim().replace(/^v/, "");
  return parseSemver(version) ? version : null;
}

export function normalizeInstalledCaskVersion(output: string): string | null {
  const tokens = output.trim().split(/\s+/);
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const version = tokens[index];
    if (version && parseSemver(version)) return version;
  }
  return null;
}

export function resolveCurrentP3Version(appVersion: string, installedCaskOutput: string): string {
  if (parseSemver(appVersion) && /-exowatt\.\d+$/.test(appVersion)) {
    return appVersion;
  }
  return normalizeInstalledCaskVersion(installedCaskOutput) ?? appVersion;
}

export function isP3ReleaseNewer(currentVersion: string, releaseTag: string): boolean {
  const releaseVersion = normalizeP3ReleaseVersion(releaseTag);
  if (!releaseVersion || !parseSemver(currentVersion)) return false;
  return compareSemverVersions(releaseVersion, currentVersion) > 0;
}

export function buildHelperArguments(input: {
  readonly helperPath: string;
  readonly parentPid: number;
  readonly brewPath: string;
  readonly ghPath: string;
  readonly appBundlePath: string;
  readonly resultPath: string;
  readonly targetVersion: string;
}): ReadonlyArray<string> {
  return [
    input.helperPath,
    "--parent-pid",
    String(input.parentPid),
    "--brew",
    input.brewPath,
    "--gh",
    input.ghPath,
    "--app",
    input.appBundlePath,
    "--result",
    input.resultPath,
    "--target-version",
    input.targetVersion,
  ];
}

export const P3_HOMEBREW_UPDATE_HELPER = `#!/bin/sh
set -u

PARENT_PID=""
BREW=""
GH=""
APP_BUNDLE=""
RESULT_PATH=""
TARGET_VERSION=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --parent-pid) PARENT_PID="$2"; shift 2 ;;
    --brew) BREW="$2"; shift 2 ;;
    --gh) GH="$2"; shift 2 ;;
    --app) APP_BUNDLE="$2"; shift 2 ;;
    --result) RESULT_PATH="$2"; shift 2 ;;
    --target-version) TARGET_VERSION="$2"; shift 2 ;;
    *) exit 64 ;;
  esac
done

write_result() {
  status="$1"
  code="$2"
  message="$3"
  temporary_result="\${RESULT_PATH}.tmp.$$"
  printf '{"status":"%s","code":"%s","message":"%s","targetVersion":"%s"}\\n' \
    "$status" "$code" "$message" "$TARGET_VERSION" > "$temporary_result"
  mv "$temporary_result" "$RESULT_PATH"
}

finish() {
  /usr/bin/open -n "$APP_BUNDLE" >/dev/null 2>&1 || true
  rm -f "$0"
  exit "$1"
}

wait_count=0
while kill -0 "$PARENT_PID" 2>/dev/null && [ "$wait_count" -lt 600 ]; do
  sleep 0.2
  wait_count=$((wait_count + 1))
done

TOKEN="$("$GH" auth token 2>/dev/null)" || TOKEN=""
if [ -z "$TOKEN" ] && [ -r "$HOME/.config/gh/hosts.yml" ]; then
  TOKEN="$(/usr/bin/awk '$1 == "oauth_token:" { print $2; exit }' "$HOME/.config/gh/hosts.yml")"
fi
if [ -z "$TOKEN" ]; then
  TOKEN="$(/usr/bin/security find-generic-password -s "gh:github.com" -w 2>/dev/null)" || TOKEN=""
fi
if [ -z "$TOKEN" ]; then
  write_result failed github-auth "Sign in with \`gh auth login\` so P3 can read the private tap"
  finish 1
fi
HOMEBREW_GITHUB_API_TOKEN="$TOKEN"
export HOMEBREW_GITHUB_API_TOKEN
HOMEBREW_NO_AUTO_UPDATE=1
export HOMEBREW_NO_AUTO_UPDATE
HOMEBREW_NO_INSTALL_CLEANUP=1
export HOMEBREW_NO_INSTALL_CLEANUP
HOMEBREW_NO_ENV_HINTS=1
export HOMEBREW_NO_ENV_HINTS
unset TOKEN

if "$BREW" list --cask "${CASK_NAME}" >/dev/null 2>&1; then
  "$BREW" upgrade --cask "${CASK_NAME}" >/dev/null 2>&1 || {
    write_result failed cask-upgrade "P3 Code could not apply the staged update. The previous app is still installed. Fallback: HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_GITHUB_API_TOKEN=\\$(gh auth token) brew upgrade --cask p3-code"
    finish 1
  }
else
  "$BREW" install --cask "${CASK_NAME}" >/dev/null 2>&1 || {
    write_result failed cask-install "P3 Code could not apply the staged update. The previous app is still installed. Fallback: HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_GITHUB_API_TOKEN=\\$(gh auth token) brew install --cask p3-code"
    finish 1
  }
fi

# exowatt: a P3 reopened while brew swapped the bundle keeps running the old build, and
# \`open -n\` only adds a second instance that exits. Stop it so the new build starts.
EXECUTABLE="$APP_BUNDLE/Contents/MacOS/$(/usr/bin/basename "$APP_BUNDLE" .app)"
# Only the launchd-started main process; its backend child shuts down with it.
STALE_APP="^$EXECUTABLE( |$)"
if /usr/bin/pkill -TERM -P 1 -f "$STALE_APP"; then
  wait_count=0
  while /usr/bin/pgrep -P 1 -f "$STALE_APP" >/dev/null && [ "$wait_count" -lt 150 ]; do
    sleep 0.2
    wait_count=$((wait_count + 1))
  done
fi

write_result succeeded updated "P3 Code was updated successfully."
finish 0
`;

function helperEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const path = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    env.PATH,
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ]
    .filter((entry): entry is string => Boolean(entry))
    .join(NodePath.delimiter);
  return {
    HOME: env.HOME,
    LANG: env.LANG,
    LC_ALL: env.LC_ALL,
    PATH: path,
    TMPDIR: env.TMPDIR,
    GH_TOKEN: env.GH_TOKEN,
    GITHUB_TOKEN: env.GITHUB_TOKEN,
    HOMEBREW_NO_AUTO_UPDATE: "1",
    HOMEBREW_NO_ENV_HINTS: "1",
    HOMEBREW_NO_INSTALL_CLEANUP: "1",
  };
}

function tokenFromGhHostsFile(contents: string): string | null {
  const githubHost = contents.match(/(?:^|\n)github\.com:\s*\n((?:[ \t]+[^\n]*(?:\n|$))*)/)?.[1];
  const rawToken = githubHost?.match(/^[ \t]+oauth_token:\s*(\S+)\s*$/m)?.[1];
  return rawToken?.replace(/^(['"])(.*)\1$/, "$2") ?? null;
}

export async function resolveGitHubAuthentication(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly dependencies: Pick<
    P3HomebrewUpdateTransportDependencies,
    "execFile" | "executableExists" | "readFile"
  >;
}): Promise<{ readonly token: string; readonly ghPath: string | null } | null> {
  const commandEnvironment = helperEnvironment(input.env);
  let ghPath = resolveExecutablePath({
    name: "gh",
    env: input.env,
    executableExists: input.dependencies.executableExists,
  });

  if (!ghPath) {
    try {
      const result = await input.dependencies.execFile("/bin/zsh", ["-lc", "command -v gh"], {
        env: commandEnvironment,
        timeout: 30_000,
      });
      const candidate = result.stdout.trim();
      if (candidate && input.dependencies.executableExists(candidate)) ghPath = candidate;
    } catch {
      // Continue to credential stores.
    }
  }

  if (ghPath) {
    try {
      const result = await input.dependencies.execFile(ghPath, ["auth", "token"], {
        env: commandEnvironment,
        timeout: 30_000,
      });
      const token = result.stdout.trim();
      if (token) return { token, ghPath };
    } catch {
      // Continue to credential stores.
    }
  }

  const home = input.env.HOME ?? NodeOS.homedir();
  try {
    const token = tokenFromGhHostsFile(
      await input.dependencies.readFile(NodePath.join(home, ".config", "gh", "hosts.yml")),
    );
    if (token) return { token, ghPath };
  } catch {
    // Continue to Keychain.
  }

  try {
    const result = await input.dependencies.execFile(
      "/usr/bin/security",
      ["find-generic-password", "-s", "gh:github.com", "-w"],
      { env: commandEnvironment, timeout: 30_000 },
    );
    const token = result.stdout.trim();
    if (token) return { token, ghPath };
  } catch {
    // No usable GitHub credential was found.
  }

  return null;
}

function readPreviousInstallFailure(
  resultPath: string,
  dependencies: P3HomebrewUpdateTransportDependencies,
): Effect.Effect<string | null> {
  return Effect.tryPromise({
    try: () => dependencies.readFile(resultPath),
    catch: (cause) => new P3UpdateResultReadError({ cause }),
  }).pipe(
    Effect.option,
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(null),
        onSome: (raw) =>
          decodeInstallResult(raw).pipe(
            Effect.option,
            Effect.map(
              Option.match({
                onNone: () => null,
                onSome: (result) => (result.status === "failed" ? result.message : null),
              }),
            ),
          ),
      }),
    ),
    Effect.ensuring(
      Effect.tryPromise({
        try: () => dependencies.removeFile(resultPath),
        catch: () => undefined,
      }).pipe(Effect.ignore),
    ),
  );
}

export function makeP3HomebrewUpdateTransport(input: {
  readonly environment: DesktopEnvironment.DesktopEnvironment["Service"];
  readonly electronApp: ElectronApp.ElectronApp["Service"];
  readonly env?: NodeJS.ProcessEnv;
  readonly processId?: number;
  readonly dependencies?: Partial<P3HomebrewUpdateTransportDependencies>;
}): DesktopUpdateTransport["Service"] {
  const dependencies = { ...defaultDependencies, ...input.dependencies };
  const env = input.env ?? process.env;
  const processId = input.processId ?? process.pid;
  const emitter = new NodeEvents.EventEmitter();
  const installResultPath = NodePath.join(input.environment.stateDir, INSTALL_RESULT_FILE_NAME);
  let releaseCache: ReleaseCache | null = null;
  let availableVersion: string | null = null;
  let stagedVersion: string | null = null;
  let resolvedGhPath: string | null = null;

  const emit = (eventName: UpdateEventName, payload?: unknown) => {
    emitter.emit(eventName, payload);
  };

  const disabledReason = Effect.sync(() => {
    if (input.environment.platform !== "darwin") {
      return "P3 Code's one-click updater is currently available on macOS.";
    }
    if (input.environment.isDevelopment || !input.environment.isPackaged) {
      return "Automatic updates are only available in packaged production builds.";
    }
    if (
      !resolveExecutablePath({
        name: "brew",
        env,
        executableExists: dependencies.executableExists,
      })
    ) {
      return "Homebrew is required to update P3 Code.";
    }
    return null;
  });

  const stageAvailableUpdate = Effect.gen(function* () {
    const targetVersion = availableVersion;
    if (!targetVersion) {
      return yield* new DesktopUpdateTransportDownloadError({
        cause: new Error("No P3 Code update is available."),
      });
    }
    if (stagedVersion === targetVersion) {
      // A repeat check (startup after web-ui, menu, timer) already reset the UI
      // to 0% via `update-available`; without this it sits at 0% forever.
      emit("download-progress", { percent: 100 });
      emit("update-downloaded", { version: targetVersion, releaseNotes: [] });
      return;
    }

    const brewPath = resolveExecutablePath({
      name: "brew",
      env,
      executableExists: dependencies.executableExists,
    });
    if (!brewPath) {
      return yield* new DesktopUpdateTransportDownloadError({
        cause: new Error("P3 Code could not resolve update prerequisites."),
        detail:
          "P3 Code could not stage the update. Fallback: HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_GITHUB_API_TOKEN=$(gh auth token) brew upgrade --cask p3-code",
      });
    }

    const authentication = yield* Effect.promise(() =>
      resolveGitHubAuthentication({ env, dependencies }),
    );
    if (!authentication) {
      return yield* new DesktopUpdateTransportDownloadError({
        cause: new Error("No GitHub authentication token was found."),
        detail: "Sign in with `gh auth login` so P3 can read the private tap",
      });
    }
    const { token } = authentication;
    resolvedGhPath = authentication.ghPath;

    const stageEnvironment: NodeJS.ProcessEnv = {
      ...helperEnvironment(env),
      HOMEBREW_GITHUB_API_TOKEN: token,
      HOMEBREW_NO_AUTO_UPDATE: "1",
      HOMEBREW_NO_ANALYTICS: "1",
      HOMEBREW_NO_ENV_HINTS: "1",
      HOMEBREW_NO_INSTALL_CLEANUP: "1",
    };
    const runCommand = (
      executable: string,
      args: ReadonlyArray<string>,
      commandEnvironment: NodeJS.ProcessEnv,
      detail: string,
    ) =>
      Effect.tryPromise({
        try: () =>
          dependencies.execFile(executable, args, {
            env: commandEnvironment,
            timeout: 5 * 60_000,
          }),
        catch: (cause) => new DesktopUpdateTransportDownloadError({ cause, detail }),
      });
    const runBrew = (args: ReadonlyArray<string>, detail: string) =>
      runCommand(brewPath, args, stageEnvironment, detail);

    emit("download-progress", { percent: 5 });
    const tapRepository = yield* runBrew(
      ["--repo", TAP_NAME],
      "P3 Code could not locate the Exowatt tap. Fallback: HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_GITHUB_API_TOKEN=$(gh auth token) brew upgrade --cask p3-code",
    );
    const tapRepositoryPath = tapRepository.stdout.trim();
    if (!tapRepositoryPath) {
      return yield* new DesktopUpdateTransportDownloadError({
        cause: new Error("Homebrew returned an empty Exowatt tap path."),
        detail:
          "P3 Code could not locate the Exowatt tap. Fallback: HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_GITHUB_API_TOKEN=$(gh auth token) brew upgrade --cask p3-code",
      });
    }
    emit("download-progress", { percent: 20 });
    const basicAuthorization = NodeBuffer.Buffer.from(`x-access-token:${token}`).toString("base64");
    yield* runCommand(
      "/usr/bin/git",
      ["-C", tapRepositoryPath, "pull", "--ff-only"],
      {
        ...stageEnvironment,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basicAuthorization}`,
      },
      "P3 Code could not refresh the Exowatt tap. Fallback: HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_GITHUB_API_TOKEN=$(gh auth token) brew upgrade --cask p3-code",
    );
    emit("download-progress", { percent: 50 });
    yield* runBrew(
      ["fetch", "--cask", CASK_NAME],
      "P3 Code could not download the update. Fallback: HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_GITHUB_API_TOKEN=$(gh auth token) brew upgrade --cask p3-code",
    );
    stagedVersion = targetVersion;
    emit("download-progress", { percent: 100 });
    emit("update-downloaded", { version: targetVersion, releaseNotes: [] });
  });

  return DesktopUpdateTransport.of({
    disabledReason,
    previousInstallFailure: readPreviousInstallFailure(installResultPath, dependencies),
    setChannel: Effect.fn("DesktopUpdateTransport.setChannel")(() => Effect.void),
    checkForUpdates: Effect.fn("DesktopUpdateTransport.checkForUpdates")(
      function* ({ force }) {
        emit("checking-for-update");
        const authentication = yield* Effect.promise(() =>
          resolveGitHubAuthentication({ env, dependencies }),
        );
        if (!authentication?.ghPath) {
          return yield* new DesktopUpdateTransportCheckError({
            cause: new Error(
              authentication
                ? "GitHub CLI was not found."
                : "Sign in with `gh auth login` so P3 can read the private tap",
            ),
            detail: authentication
              ? undefined
              : "Sign in with `gh auth login` so P3 can read the private tap",
          });
        }
        const ghPath = authentication.ghPath;
        resolvedGhPath = ghPath;
        const now = dependencies.now();
        let releaseVersion =
          !force && releaseCache && now - releaseCache.checkedAtMs < RELEASE_CACHE_TTL_MS
            ? releaseCache.version
            : null;

        if (!releaseVersion) {
          const result = yield* Effect.tryPromise({
            try: () =>
              dependencies.execFile(
                ghPath,
                [
                  "api",
                  "--method",
                  "GET",
                  "-H",
                  "Accept: application/vnd.github+json",
                  `repos/${RELEASE_REPOSITORY}/releases/latest`,
                  "--jq",
                  ".tag_name",
                ],
                {
                  env: {
                    ...helperEnvironment(env),
                    GH_PAGER: "cat",
                    GH_TOKEN: authentication.token,
                  },
                  timeout: 30_000,
                },
              ),
            catch: (cause) => new DesktopUpdateTransportCheckError({ cause }),
          });
          releaseVersion = normalizeP3ReleaseVersion(result.stdout);
          if (!releaseVersion) {
            return yield* new DesktopUpdateTransportCheckError({
              cause: new Error("The latest P3 Code release tag is not a valid version."),
            });
          }
          releaseCache = { checkedAtMs: now, version: releaseVersion };
        }

        const brewPath = resolveExecutablePath({
          name: "brew",
          env,
          executableExists: dependencies.executableExists,
        });
        const installedVersion = brewPath
          ? yield* Effect.tryPromise({
              try: () =>
                dependencies.execFile(brewPath, ["list", "--cask", "--versions", CASK_NAME], {
                  env: {
                    ...helperEnvironment(env),
                    HOMEBREW_GITHUB_API_TOKEN: authentication.token,
                  },
                  timeout: 30_000,
                }),
              catch: () => undefined,
            }).pipe(
              Effect.option,
              Effect.map(
                Option.match({
                  onNone: () => input.environment.appVersion,
                  onSome: (result) =>
                    resolveCurrentP3Version(input.environment.appVersion, result.stdout),
                }),
              ),
            )
          : input.environment.appVersion;

        if (isP3ReleaseNewer(installedVersion, releaseVersion)) {
          availableVersion = releaseVersion;
          const updateInfo = { version: releaseVersion, releaseNotes: [] };
          emit("update-available", updateInfo);
          emit("download-progress", { percent: 0 });
          yield* stageAvailableUpdate.pipe(
            Effect.catchTags({
              DesktopUpdateTransportDownloadError: (error) =>
                Effect.sync(() => emit("update-staging-error", error)),
            }),
          );
        } else {
          availableVersion = null;
          stagedVersion = null;
          emit("update-not-available");
        }
      },
      Effect.catchTags({
        DesktopUpdateTransportCheckError: (error) =>
          Effect.sync(() => emit("error", error)).pipe(Effect.andThen(Effect.fail(error))),
      }),
    ),
    downloadUpdate: Effect.suspend(() => stageAvailableUpdate),
    quitAndInstall: Effect.gen(function* () {
      const targetVersion = availableVersion;
      if (!targetVersion) {
        return yield* new DesktopUpdateTransportInstallError({
          cause: new Error("No P3 Code update is available."),
        });
      }
      const brewPath = resolveExecutablePath({
        name: "brew",
        env,
        executableExists: dependencies.executableExists,
      });
      const ghPath =
        resolvedGhPath ??
        resolveExecutablePath({
          name: "gh",
          env,
          executableExists: dependencies.executableExists,
        }) ??
        "/usr/bin/false";
      const appBundlePath = resolveMacAppBundlePath(
        input.environment.appPath,
        input.environment.resourcesPath,
      );
      if (!brewPath || !appBundlePath) {
        return yield* new DesktopUpdateTransportInstallError({
          cause: new Error("P3 Code could not resolve the updater prerequisites."),
        });
      }

      const helperPath = NodePath.join(
        dependencies.temporaryDirectory,
        `p3-code-updater-${dependencies.randomId()}.sh`,
      );
      yield* Effect.tryPromise({
        try: async () => {
          await dependencies.makeDirectory(input.environment.stateDir);
          await dependencies.writeFile(helperPath, P3_HOMEBREW_UPDATE_HELPER, 0o700);
          const helper = dependencies.spawnDetached(
            "/bin/sh",
            buildHelperArguments({
              helperPath,
              parentPid: processId,
              brewPath,
              ghPath,
              appBundlePath,
              resultPath: installResultPath,
              targetVersion,
            }),
            { env: helperEnvironment(env) },
          );
          helper.unref();
        },
        catch: (cause) => new DesktopUpdateTransportInstallError({ cause }),
      });
      yield* input.electronApp.quit;
    }),
    on: Effect.fn("DesktopUpdateTransport.on")((eventName, listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          emitter.on(eventName, listener);
        }),
        () =>
          Effect.sync(() => {
            emitter.removeListener(eventName, listener);
          }),
      ).pipe(Effect.asVoid),
    ),
  });
}

export const layer = Layer.effect(
  DesktopUpdateTransport,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const electronApp = yield* ElectronApp.ElectronApp;
    return makeP3HomebrewUpdateTransport({ environment, electronApp });
  }),
);
