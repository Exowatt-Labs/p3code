import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import type * as ElectronApp from "../electron/ElectronApp.ts";
import {
  buildHelperArguments,
  isP3ReleaseNewer,
  makeP3HomebrewUpdateTransport,
  normalizeInstalledCaskVersion,
  normalizeP3ReleaseVersion,
  P3_HOMEBREW_UPDATE_HELPER,
  resolveCurrentP3Version,
  resolveExecutablePath,
  resolveGitHubAuthentication,
  resolveMacAppBundlePath,
  type P3HomebrewUpdateTransportDependencies,
} from "./P3HomebrewUpdateTransport.ts";

const environment = {
  appVersion: "1.2.3-exowatt.4",
  appPath: "/Applications/P3 Code.app/Contents/Resources/app.asar",
  resourcesPath: "/Applications/P3 Code.app/Contents/Resources",
  stateDir: "/Users/test/Library/Application Support/t3code",
  platform: "darwin",
  isDevelopment: false,
  isPackaged: true,
} as DesktopEnvironment.DesktopEnvironment["Service"];

const electronApp = {
  quit: Effect.void,
} as ElectronApp.ElectronApp["Service"];

function dependencies(
  overrides: Partial<P3HomebrewUpdateTransportDependencies> = {},
): Partial<P3HomebrewUpdateTransportDependencies> {
  return {
    now: () => 1_000,
    executableExists: (path) =>
      path === "/opt/homebrew/bin/brew" || path === "/opt/homebrew/bin/gh",
    execFile: async (_executable, args) => {
      if (args[0] === "api") return { stdout: "v1.2.3-exowatt.5\n" };
      if (args[0] === "list") return { stdout: "p3-code 1.2.3-exowatt.4\n" };
      if (args[0] === "auth") return { stdout: "test-token\n" };
      if (args[0] === "--repo") return { stdout: "/opt/homebrew/tap\n" };
      return { stdout: "" };
    },
    writeFile: async () => undefined,
    readFile: async () => {
      throw new Error("missing");
    },
    removeFile: async () => undefined,
    makeDirectory: async () => undefined,
    spawnDetached: () => ({ unref: () => undefined }),
    randomId: () => "test-id",
    temporaryDirectory: "/tmp",
    ...overrides,
  };
}

describe("P3HomebrewUpdateTransport version handling", () => {
  it("normalizes P3 release tags and compares Exowatt release numbers", () => {
    assert.equal(normalizeP3ReleaseVersion(" v1.2.3-exowatt.5\n"), "1.2.3-exowatt.5");
    assert.equal(normalizeInstalledCaskVersion("p3-code 1.2.3-exowatt.5\n"), "1.2.3-exowatt.5");
    assert.isTrue(isP3ReleaseNewer("1.2.3-exowatt.4", "v1.2.3-exowatt.5"));
    assert.isTrue(isP3ReleaseNewer("1.2.3-exowatt.99", "v1.3.0-exowatt.1"));
    assert.isFalse(isP3ReleaseNewer("1.2.3-exowatt.5", "v1.2.3-exowatt.5"));
    assert.isFalse(isP3ReleaseNewer("1.2.3-exowatt.5", "not-a-version"));
    assert.equal(
      resolveCurrentP3Version("1.2.3-exowatt.5", "p3-code 1.2.3-exowatt.4\n"),
      "1.2.3-exowatt.5",
    );
    assert.equal(resolveCurrentP3Version("0.0.36", "p3-code 1.2.3-exowatt.5\n"), "1.2.3-exowatt.5");
  });

  it("finds Apple Silicon and Intel Homebrew installations", () => {
    assert.equal(
      resolveExecutablePath({
        name: "brew",
        env: { PATH: "/usr/bin" },
        executableExists: (path) => path === "/opt/homebrew/bin/brew",
      }),
      "/opt/homebrew/bin/brew",
    );
    assert.equal(
      resolveExecutablePath({
        name: "brew",
        env: { PATH: "/usr/bin" },
        executableExists: (path) => path === "/usr/local/bin/brew",
      }),
      "/usr/local/bin/brew",
    );
  });

  it("finds gh outside a Finder-launched app PATH before falling back to PATH", () => {
    assert.equal(
      resolveExecutablePath({
        name: "gh",
        env: { PATH: "/usr/bin" },
        executableExists: (path) => path === "/opt/homebrew/bin/gh",
      }),
      "/opt/homebrew/bin/gh",
    );
    assert.equal(
      resolveExecutablePath({
        name: "gh",
        env: { PATH: "/custom/bin" },
        executableExists: (path) => path === "/custom/bin/gh",
      }),
      "/custom/bin/gh",
    );
  });

  it("derives the app bundle without changing its user-data directory", () => {
    assert.equal(
      resolveMacAppBundlePath(environment.appPath, environment.resourcesPath),
      "/Applications/P3 Code.app",
    );
  });
});

describe("P3HomebrewUpdateTransport GitHub authentication", () => {
  it("uses a login-shell gh before reading credential stores", async () => {
    let configRead = false;
    const result = await resolveGitHubAuthentication({
      env: { HOME: "/Users/test", PATH: "/usr/bin" },
      dependencies: {
        executableExists: (path) => path === "/custom/bin/gh",
        execFile: async (executable) =>
          executable === "/bin/zsh"
            ? { stdout: "/custom/bin/gh\n" }
            : { stdout: "login-shell-token\n" },
        readFile: async () => {
          configRead = true;
          return "";
        },
      },
    });

    assert.deepEqual(result, { token: "login-shell-token", ghPath: "/custom/bin/gh" });
    assert.isFalse(configRead);
  });

  it("uses hosts.yml after gh auth token is empty", async () => {
    let securityCalled = false;
    const result = await resolveGitHubAuthentication({
      env: { HOME: "/Users/test", PATH: "/usr/bin" },
      dependencies: {
        executableExists: (path) => path === "/opt/homebrew/bin/gh",
        execFile: async (executable) => {
          if (executable === "/usr/bin/security") securityCalled = true;
          return { stdout: "" };
        },
        readFile: async () => "github.com:\n    oauth_token: config-token\n",
      },
    });

    assert.deepEqual(result, { token: "config-token", ghPath: "/opt/homebrew/bin/gh" });
    assert.isFalse(securityCalled);
  });

  it("uses the gh Keychain entry last", async () => {
    const calls: string[] = [];
    const result = await resolveGitHubAuthentication({
      env: { HOME: "/Users/test", PATH: "/usr/bin" },
      dependencies: {
        executableExists: (path) => path === "/opt/homebrew/bin/gh",
        execFile: async (executable) => {
          calls.push(executable);
          return { stdout: executable === "/usr/bin/security" ? "keychain-token\n" : "" };
        },
        readFile: async () => {
          calls.push("hosts.yml");
          return "github.com:\n    user: test\n";
        },
      },
    });

    assert.deepEqual(result, { token: "keychain-token", ghPath: "/opt/homebrew/bin/gh" });
    assert.deepEqual(calls, ["/opt/homebrew/bin/gh", "hosts.yml", "/usr/bin/security"]);
  });
});

describe("P3HomebrewUpdateTransport checks", () => {
  it.effect("caches automatic polls and bypasses the cache for forced checks", () => {
    let releaseCalls = 0;
    const commandArguments: Array<ReadonlyArray<string>> = [];
    const transport = makeP3HomebrewUpdateTransport({
      environment,
      electronApp,
      env: { PATH: "/usr/bin", HOME: "/Users/test" },
      dependencies: dependencies({
        execFile: async (_executable, args) => {
          commandArguments.push(args);
          if (args[0] === "api") {
            releaseCalls += 1;
            return { stdout: "v1.2.3-exowatt.5\n" };
          }
          if (args[0] === "list") return { stdout: "p3-code 1.2.3-exowatt.4\n" };
          if (args[0] === "auth") return { stdout: "test-token\n" };
          if (args[0] === "--repo") return { stdout: "/opt/homebrew/tap\n" };
          return { stdout: "" };
        },
      }),
    });
    const events: string[] = [];

    return Effect.scoped(
      Effect.gen(function* () {
        yield* transport.on("update-available", () => events.push("available"));
        yield* transport.on("update-downloaded", () => events.push("ready"));
        yield* transport.checkForUpdates({ force: false });
        yield* transport.checkForUpdates({ force: false });
        yield* transport.checkForUpdates({ force: true });

        assert.equal(releaseCalls, 2);
        assert.include(
          commandArguments.find((args) => args[0] === "api") ?? [],
          "repos/Exowatt-Labs/p3code/releases/latest",
        );
        assert.notInclude(commandArguments.flat().join(" "), "pingdotgg/t3code");
        assert.deepEqual(events, [
          "available",
          "ready",
          "available",
          "ready",
          "available",
          "ready",
        ]);
      }),
    );
  });

  it.effect("reports no update when the installed release is current", () => {
    const transport = makeP3HomebrewUpdateTransport({
      environment,
      electronApp,
      dependencies: dependencies({
        execFile: async (_executable, args) =>
          args[0] === "api"
            ? { stdout: "v1.2.3-exowatt.4\n" }
            : { stdout: "p3-code 1.2.3-exowatt.4\n" },
      }),
    });
    let noUpdate = false;

    return Effect.scoped(
      Effect.gen(function* () {
        yield* transport.on("update-not-available", () => {
          noUpdate = true;
        });
        yield* transport.checkForUpdates({ force: true });
        assert.isTrue(noUpdate);
      }),
    );
  });

  it.effect("uses the installed cask version when the packaged bundle version is stale", () => {
    const transport = makeP3HomebrewUpdateTransport({
      environment: { ...environment, appVersion: "0.0.36" },
      electronApp,
      dependencies: dependencies({
        execFile: async (_executable, args) =>
          args[0] === "api"
            ? { stdout: "v1.2.3-exowatt.5\n" }
            : { stdout: "p3-code 1.2.3-exowatt.5\n" },
      }),
    });
    let noUpdate = false;

    return Effect.scoped(
      Effect.gen(function* () {
        yield* transport.on("update-not-available", () => {
          noUpdate = true;
        });
        yield* transport.checkForUpdates({ force: true });
        assert.isTrue(noUpdate);
      }),
    );
  });

  it.effect("uses the stamped bundle version when Homebrew metadata is stale", () => {
    const transport = makeP3HomebrewUpdateTransport({
      environment: { ...environment, appVersion: "1.2.3-exowatt.5" },
      electronApp,
      dependencies: dependencies({
        execFile: async (_executable, args) =>
          args[0] === "api"
            ? { stdout: "v1.2.3-exowatt.5\n" }
            : { stdout: "p3-code 1.2.3-exowatt.4\n" },
      }),
    });
    let noUpdate = false;

    return Effect.scoped(
      Effect.gen(function* () {
        yield* transport.on("update-not-available", () => {
          noUpdate = true;
        });
        yield* transport.checkForUpdates({ force: true });
        assert.isTrue(noUpdate);
      }),
    );
  });
});

describe("P3HomebrewUpdateTransport helper execution", () => {
  it.effect("stages with fetch only and does not mutate the app bundle", () => {
    let appQuit = false;
    let helperWritten = false;
    let helperSpawned = false;
    const commands: Array<{
      executable: string;
      args: ReadonlyArray<string>;
      env: NodeJS.ProcessEnv;
    }> = [];
    const transport = makeP3HomebrewUpdateTransport({
      environment,
      electronApp: {
        ...electronApp,
        quit: Effect.sync(() => {
          appQuit = true;
        }),
      } as ElectronApp.ElectronApp["Service"],
      dependencies: dependencies({
        execFile: async (executable, args, options) => {
          commands.push({ executable, args, env: options.env });
          if (args[0] === "api") return { stdout: "v1.2.3-exowatt.5\n" };
          if (args[0] === "list") return { stdout: "p3-code 1.2.3-exowatt.4\n" };
          if (args[0] === "auth") return { stdout: "secret-test-token\n" };
          if (args[0] === "--repo") return { stdout: "/opt/homebrew/tap\n" };
          return { stdout: "" };
        },
        writeFile: async () => {
          helperWritten = true;
        },
        spawnDetached: () => {
          helperSpawned = true;
          return { unref: () => undefined };
        },
      }),
    });
    const events: string[] = [];

    return Effect.scoped(
      Effect.gen(function* () {
        yield* transport.on("download-progress", () => events.push("progress"));
        yield* transport.on("update-downloaded", () => events.push("ready"));
        yield* transport.checkForUpdates({ force: true });

        assert.deepInclude(
          commands.map(({ args }) => args),
          ["--repo", "exowatt-labs/exowatt"],
        );
        assert.notInclude(
          commands.flatMap(({ args }) => args),
          "--force-auto-update",
        );
        assert.deepInclude(
          commands.map(({ args }) => args),
          ["-C", "/opt/homebrew/tap", "pull", "--ff-only"],
        );
        assert.deepInclude(
          commands.map(({ args }) => args),
          ["fetch", "--cask", "p3-code"],
        );
        assert.notInclude(commands.flatMap(({ args }) => args).join(" "), "secret-test-token");
        assert.equal(
          commands.find(({ args }) => args[0] === "fetch")?.env.HOMEBREW_GITHUB_API_TOKEN,
          "secret-test-token",
        );
        for (const command of commands.filter(({ executable }) => executable.endsWith("/brew"))) {
          assert.equal(command.env.HOMEBREW_GITHUB_API_TOKEN, "secret-test-token");
          assert.match(command.env.PATH ?? "", /^\/opt\/homebrew\/bin:\/usr\/local\/bin:/);
          assert.equal(command.env.HOMEBREW_NO_AUTO_UPDATE, "1");
          assert.equal(command.env.HOMEBREW_NO_INSTALL_CLEANUP, "1");
          assert.equal(command.env.HOMEBREW_NO_ENV_HINTS, "1");
        }
        assert.isFalse(
          commands.some(
            ({ executable, args }) =>
              executable.endsWith("/brew") &&
              (["install", "reinstall"].includes(args[0] ?? "") ||
                args[0] === "update" ||
                (args[0] === "upgrade" &&
                  (args[1] !== "--cask" || args[2] !== "p3-code" || args.length !== 3))),
          ),
        );
        assert.notInclude(
          commands
            .filter(({ executable }) => executable.endsWith("/brew"))
            .map(({ args }) => args[0]),
          "upgrade",
        );
        assert.isFalse(helperWritten);
        assert.isFalse(helperSpawned);
        assert.isFalse(appQuit);
        assert.equal(events.at(-1), "ready");
      }),
    );
  });

  it.effect("surfaces a manual fallback when background staging fails", () => {
    const transport = makeP3HomebrewUpdateTransport({
      environment,
      electronApp,
      dependencies: dependencies({
        execFile: async (_executable, args) => {
          if (args[0] === "api") return { stdout: "v1.2.3-exowatt.5\n" };
          if (args[0] === "list") return { stdout: "p3-code 1.2.3-exowatt.4\n" };
          if (args[0] === "auth") return { stdout: "test-token\n" };
          if (args[0] === "--repo") return { stdout: "/opt/homebrew/tap\n" };
          if (args[0] === "fetch") throw new Error("network unavailable");
          return { stdout: "" };
        },
      }),
    });
    let stagingError = "";

    return Effect.scoped(
      Effect.gen(function* () {
        yield* transport.on("update-staging-error", (error: Error) => {
          stagingError = error.message;
        });
        yield* transport.checkForUpdates({ force: true });
        assert.include(stagingError, "HOMEBREW_NO_AUTO_UPDATE=1");
        assert.include(stagingError, "brew upgrade --cask p3-code");
      }),
    );
  });

  it.effect("gives an exact sign-in action when no private-repo token exists", () => {
    const transport = makeP3HomebrewUpdateTransport({
      environment,
      electronApp,
      dependencies: dependencies({
        execFile: async (_executable, args) => {
          if (args[0] === "api") return { stdout: "v1.2.3-exowatt.5\n" };
          if (args[0] === "list") return { stdout: "p3-code 1.2.3-exowatt.4\n" };
          if (args[0] === "auth") return { stdout: "" };
          return { stdout: "" };
        },
      }),
    });
    let stagingError = "";

    return Effect.scoped(
      Effect.gen(function* () {
        yield* transport.on("error", (error: Error) => {
          stagingError = error.message;
        });
        yield* transport.checkForUpdates({ force: true }).pipe(Effect.ignore);
        assert.equal(stagingError, "Sign in with `gh auth login` so P3 can read the private tap");
      }),
    );
  });

  it("builds secret-free, explicit helper arguments", () => {
    const args = buildHelperArguments({
      helperPath: "/tmp/updater.sh",
      parentPid: 42,
      brewPath: "/opt/homebrew/bin/brew",
      ghPath: "/opt/homebrew/bin/gh",
      appBundlePath: "/Applications/P3 Code.app",
      resultPath: "/Users/test/Library/Application Support/t3code/p3-update-result.json",
      targetVersion: "1.2.3-exowatt.5",
    });

    assert.deepEqual(args, [
      "/tmp/updater.sh",
      "--parent-pid",
      "42",
      "--brew",
      "/opt/homebrew/bin/brew",
      "--gh",
      "/opt/homebrew/bin/gh",
      "--app",
      "/Applications/P3 Code.app",
      "--result",
      "/Users/test/Library/Application Support/t3code/p3-update-result.json",
      "--target-version",
      "1.2.3-exowatt.5",
    ]);
    assert.notInclude(args.join(" "), "token");
    assert.include(P3_HOMEBREW_UPDATE_HELPER, 'TOKEN="$("$GH" auth token 2>/dev/null)"');
    assert.include(P3_HOMEBREW_UPDATE_HELPER, "export HOMEBREW_GITHUB_API_TOKEN");
    assert.include(P3_HOMEBREW_UPDATE_HELPER, "export HOMEBREW_NO_AUTO_UPDATE");
    assert.include(P3_HOMEBREW_UPDATE_HELPER, "export HOMEBREW_NO_INSTALL_CLEANUP");
    assert.include(P3_HOMEBREW_UPDATE_HELPER, '"$BREW" upgrade --cask "p3-code"');
    assert.notInclude(P3_HOMEBREW_UPDATE_HELPER, '"$BREW" update');
    // A P3 reopened mid-upgrade is stopped before the relaunch, or the old build keeps running.
    const stopStale = P3_HOMEBREW_UPDATE_HELPER.indexOf('pkill -TERM -P 1 -f "$STALE_APP"');
    assert.isAbove(stopStale, P3_HOMEBREW_UPDATE_HELPER.indexOf('"$BREW" upgrade --cask'));
    assert.isBelow(stopStale, P3_HOMEBREW_UPDATE_HELPER.indexOf("write_result succeeded"));
  });

  it.effect("launches a detached helper with the resolved updater prerequisites", () => {
    let spawned:
      | {
          executable: string;
          args: ReadonlyArray<string>;
          env: NodeJS.ProcessEnv;
          unrefCalled: boolean;
        }
      | undefined;
    const transport = makeP3HomebrewUpdateTransport({
      environment,
      electronApp,
      env: {
        PATH: "/usr/bin",
        HOME: "/Users/test",
        GH_TOKEN: "inherited-secure-token",
        UNRELATED_SECRET: "must-not-propagate",
      },
      processId: 42,
      dependencies: dependencies({
        spawnDetached: (executable, args, options) => {
          spawned = { executable, args, env: options.env, unrefCalled: false };
          return {
            unref: () => {
              if (spawned) spawned.unrefCalled = true;
            },
          };
        },
      }),
    });

    return Effect.gen(function* () {
      yield* transport.checkForUpdates({ force: true });
      yield* transport.quitAndInstall;

      assert.isDefined(spawned);
      assert.equal(spawned?.executable, "/bin/sh");
      assert.include(spawned?.args ?? [], "--parent-pid");
      assert.include(spawned?.args ?? [], "/opt/homebrew/bin/brew");
      assert.equal(spawned?.env.GH_TOKEN, "inherited-secure-token");
      assert.notProperty(spawned?.env ?? {}, "UNRELATED_SECRET");
      assert.isTrue(spawned?.unrefCalled ?? false);
    });
  });

  it.effect("consumes a prior helper failure for next-launch recovery", () => {
    let removedPath: string | undefined;
    const transport = makeP3HomebrewUpdateTransport({
      environment,
      electronApp,
      dependencies: dependencies({
        readFile: async () =>
          JSON.stringify({
            status: "failed",
            message: "Homebrew could not upgrade P3 Code. The previous app is still installed.",
          }),
        removeFile: async (path) => {
          removedPath = path;
        },
      }),
    });

    return Effect.gen(function* () {
      assert.equal(
        yield* transport.previousInstallFailure,
        "Homebrew could not upgrade P3 Code. The previous app is still installed.",
      );
      assert.equal(
        removedPath,
        "/Users/test/Library/Application Support/t3code/p3-update-result.json",
      );
    });
  });
});
