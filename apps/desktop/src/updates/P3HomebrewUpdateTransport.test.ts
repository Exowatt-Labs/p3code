import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import type * as ElectronApp from "../electron/ElectronApp.ts";
import {
  buildHelperArguments,
  isP3ReleaseNewer,
  makeP3HomebrewUpdateTransport,
  normalizeP3ReleaseVersion,
  resolveExecutablePath,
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
    execFile: async () => ({ stdout: "v1.2.3-exowatt.5\n" }),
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
    assert.isTrue(isP3ReleaseNewer("1.2.3-exowatt.4", "v1.2.3-exowatt.5"));
    assert.isTrue(isP3ReleaseNewer("1.2.3-exowatt.99", "v1.3.0-exowatt.1"));
    assert.isFalse(isP3ReleaseNewer("1.2.3-exowatt.5", "v1.2.3-exowatt.5"));
    assert.isFalse(isP3ReleaseNewer("1.2.3-exowatt.5", "not-a-version"));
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

  it("derives the app bundle without changing its user-data directory", () => {
    assert.equal(
      resolveMacAppBundlePath(environment.appPath, environment.resourcesPath),
      "/Applications/P3 Code.app",
    );
  });
});

describe("P3HomebrewUpdateTransport checks", () => {
  it.effect("caches automatic polls and bypasses the cache for forced checks", () => {
    let calls = 0;
    const commandArguments: Array<ReadonlyArray<string>> = [];
    const transport = makeP3HomebrewUpdateTransport({
      environment,
      electronApp,
      env: { PATH: "/usr/bin", HOME: "/Users/test" },
      dependencies: dependencies({
        execFile: async (_executable, args) => {
          calls += 1;
          commandArguments.push(args);
          return { stdout: "v1.2.3-exowatt.5\n" };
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

        assert.equal(calls, 2);
        assert.include(commandArguments[0] ?? [], "repos/Exowatt-Labs/p3code/releases/latest");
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
        execFile: async () => ({ stdout: "v1.2.3-exowatt.4\n" }),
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
